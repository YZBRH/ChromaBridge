# ChromaBridge UserScript (Plugin) Authoring Guide

> Language: English | [简体中文](./USERSCRIPT_GUIDE_zh.md)

Applies to: **ChromaBridge ≥ 1.0.0**.

This guide describes the ChromaBridge UserScript system: how to author, import, and debug a `.user.js`, as well as all GM APIs, matching rules, execution model, and known limitations. User scripts run in the page's **MAIN world** and provide a Tampermonkey-compatible GM interface through the extension's built-in bridge layer. **Importing and running `.user.js` scripts in Tampermonkey / Greasemonkey format is supported**, and exported files can also be used directly in Tampermonkey / Violentmonkey. Compatibility scope and differences are defined in [Section 9](#9-tampermonkey-compatibility-and-differences).

---

## Table of contents

1. [Quick start](#1-quick-start)
2. [Installation and execution](#2-installation-and-execution)
3. [Metadata reference](#3-metadata-reference)
4. [Matching and execution order](#4-matching-and-execution-order)
5. [Execution model and security boundaries](#5-execution-model-and-security-boundaries)
6. [GM API reference](#6-gm-api-reference)
7. [Dependencies and resources](#7-dependencies-and-resources)
8. [Debugging](#8-debugging)
9. [Tampermonkey compatibility and differences](#9-tampermonkey-compatibility-and-differences)
10. [Complete examples](#10-complete-examples)
11. [Release requirements (maintainers)](#11-release-requirements-maintainers)

---

## 1. Quick start

A minimal user script:

```javascript
// ==UserScript==
// @name         Example: hide promo banner
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @description  Hide the top promotion banner on the example site
// @match        https://example.com/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  const banner = document.querySelector('.promo-banner');
  if (banner) banner.remove();
})();
```

Before using GM APIs, declare `@grant` in the metadata:

```javascript
// ==UserScript==
// @name         Example: theme toggle
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://example.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// ==/UserScript==

const KEY = 'theme';
document.documentElement.dataset.theme = GM_getValue(KEY, 'light');

GM_registerMenuCommand('Toggle theme', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  GM_setValue(KEY, next);
});
```

After import, scripts are **disabled** by default; review permissions and enable the script in the sidebar under "User Scripts".

---

## 2. Installation and execution

### 2.1 Import from the sidebar

Sidebar → "User Scripts" → "Import":

- Select a local `.user.js` file (Tampermonkey / Greasemonkey format; maximum **2 MB** per file, up to **20** at once);
- Or paste the script source directly.

Before import, the parsed result and warnings are displayed; nothing is written until confirmation. Imported scripts are **disabled** by default and run automatically according to their rules only after being enabled. Re-importing updates an existing imported script in place when it has the same "name + namespace", preserving the id, enabled state, order, and GM storage.

### 2.2 Install from a link (`.user.js` URL)

When visiting an http(s) link ending in `.user.js`, or downloading such a file, the browser opens the extension's built-in **install confirmation page**:

- Displays script name, version, author, match/exclude rules, `@require` / `@resource`, GM permissions, warnings, and a source preview;
- Clicking "Install" imports the script (disabled by default); selecting "Enable after install" enables it immediately after import.

Interception applies only to URLs whose path ends in `.user.js` and downloads pointing to such URLs; `.user.js` files exported by the extension itself are not intercepted. The install page fetches the script URL **without cookies** (`credentials: 'omit'`). For scripts that require authentication to download, download the file to local storage in a normal tab first, then import it through 2.1.

### 2.3 Execution modes

| Mode        | Description                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic   | After being enabled, runs on page load according to `@match` / `@include` / `@exclude`                                                    |
| Manual      | The "Run" button on a sidebar script row bypasses URL matching and executes the script in the current tab                                 |
| Multi-frame | Runs in all frames by default unless `@noframes` is declared (both automatic and manual runs; see Section 8 for debugger fallback limits) |
| Silent mode | The sidebar "Silent execution" switch disables the completion notice after each run without affecting script behavior                     |

Manual-run GM authorization is recorded per "script + tab (+ frame)" in `chrome.storage.session`, remains valid across Service Worker restarts, and is cleared when the tab closes; scripts declaring allFrames receive authorization covering all frames in that tab.

---

## 3. Metadata reference

The metadata block format matches Tampermonkey / Greasemonkey:

```javascript
// ==UserScript==
// @name ...
// ==/UserScript==
```

### 3.1 Supported keys

| Key                                   | Description                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `@name`                               | Script name; supports localized forms `@name:zh-CN 名称` and `@name:en Name`, selected according to browser language |
| `@namespace`                          | Namespace, used to identify the "same script" for in-place updates                                                   |
| `@version`                            | Version number; display only and not used for automatic updates                                                      |
| `@description`                        | Description; also supports `@description:xx` localization                                                            |
| `@author`                             | Author                                                                                                               |
| `@homepageURL` / `@homepage`          | Home page, exposed as `GM_info.script.homepage`                                                                      |
| `@icon` / `@iconURL` / `@defaulticon` | Icon (`http(s)` / `data:` URL), displayed in the sidebar script list and install page                                |
| `@match`                              | Chrome match patterns, may span multiple lines; `<all_urls>` is equivalent to `*://*/*`                              |
| `@include`                            | Additional include rules: globs or `/regex/`; syntax is not restricted by Chrome                                     |
| `@exclude`                            | Exclude rules: globs, `/regex/`, or `@match`-style patterns                                                          |
| `@exclude-match`                      | Chrome-style exclude match patterns                                                                                  |
| `@run-at`                             | `document-start` / `document-end` / `document-idle` (`document-body` is mapped to `document-idle`)                   |
| `@grant`                              | Declares the GM APIs used; both legacy `GM_xxx` and modern `GM.xxx` forms are accepted                               |
| `@connect`                            | Hosts that `GM_xmlhttpRequest` (and `GM_cookie`) may access cross-origin; may span multiple lines                    |
| `@require`                            | Remote JS loaded and executed before the script; may span multiple lines and runs in declaration order               |
| `@resource`                           | Remote resources read via `GM_getResourceText` / `GM_getResourceURL`; format `@resource name URL`                    |
| `@noframes`                           | Run only in the top-level frame; when omitted, scripts run in all frames                                             |
| `@chrome-mcp-plus-order`              | Private key: automatic execution order; lower values run first                                                       |
| `@chrome-mcp-plus-manual`             | Private key: manual-run only; written automatically on export                                                        |

Unknown metadata (such as `@license` and `@antifeature`) is ignored; `@updateURL` / `@downloadURL` produce warnings but do not enable automatic updates.

### 3.2 `@grant` syntax

The following two forms are equivalent; the modern form is recommended:

```text
@grant GM.getValue
@grant GM.setValue
```

```text
@grant GM_getValue
@grant GM_setValue
```

`@grant none` means no GM APIs are used: the GM compatibility layer is not injected. The script still runs in the MAIN world, but `GM_*` / `GM.*` / `GM_info` / `unsafeWindow` are undefined; use page objects such as `window` and `document` directly.

Native window capabilities follow Tampermonkey conventions and require no extension-side implementation: `window.close`, `window.focus`, and `window.onurlchange`.

Both legacy `GM_xxx` and modern `GM.xxx` forms are supported in `@grant`; unknown `GM_*` / `GM.*` grants produce an import warning and throw when called.

### 3.3 `@connect`

For `GM_xmlhttpRequest`, **same-origin requests are always allowed**; cross-origin requests must be listed in `@connect`:

```text
@connect api.example.com
@connect *.example.com
@connect *
```

- `*.example.com` matches both `example.com` and any subdomain;
- `*` allows all hosts;
- A scheme or port may be included; matching considers only the hostname;
- When unauthorized, the request throws: `GM_xmlhttpRequest 被 @connect 拒绝：…` (rejected by `@connect`);
- `GM_cookie` is also subject to `@connect`: apart from the current page's same-origin host (or its parent domain), accessing other hosts requires declaring them in `@connect`;
- `@connect` does not restrict `GM_download` and does not restrict scripts from directly using the page's `fetch` / `XMLHttpRequest`.

---

## 4. Matching and execution order

### 4.1 Matching

- With `@match` / `@include`, scripts run when "any include matches and no exclude matches";
- With only exclude rules and no include rules, the script is treated as manual-only;
- Without `@match` / `@include` (and no explicit `matchType`), the script is **manual-run**;
- `@match` supports Chrome syntax; Tampermonkey-style patterns with wildcard hosts or ports (such as `*://*iwara*/*` and `https://host:8443/*`) are matched at runtime using equivalent regular expressions;
- `@include` supports both globs and `/regex/`; `@exclude` / `@exclude-match` are compiled to regex excludes at runtime.

### 4.2 Order and timing

- For the same trigger timing, scripts run in ascending `order` (default 100, adjustable by dragging in the sidebar);
- At `document-start`, the DOM may not yet be built; this timing suits request interception and early patching;
- `document-end` / `document-idle` suit DOM manipulation;
- Automatic runs are rate-limited per "tab + timing + URL" to prevent repeated execution during navigation churn.

---

## 5. Execution model and security boundaries

- Scripts execute in the page's **MAIN world** via `chrome.userScripts`; when unavailable, execution falls back to CDP debugger injection (a debugging banner appears). Both backends support multiple frames, but automatic triggering in the debugger fallback is driven only by top-level frame navigation (see Section 8).
- GM call chain: script (MAIN world) ↔ bridge content script (extension isolated world) ↔ background Service Worker, using a per-execution `MessagePort`. The bridge is injected on demand only when a GM script is present; `window.postMessage` carries only handshake signals containing no secrets (instance ID + one-time random challenge).
- **Port encryption**: Because the page can listen to `window.postMessage` and claim the transferred `MessagePort`, every frame on the port is ciphertext. The script first sends an authenticated hello using a key derived from "shared token + random challenge"; after confirmation, the bridge generates a per-execution channel key and returns it encrypted with the handshake key. All subsequent requests, responses, events, and menu commands use the channel key for HMAC-SHA-256 encryption + authentication with strictly increasing directional sequence numbers: the page can neither decrypt nor forge or replay messages. The implementation does not rely on `crypto.subtle` and works on http pages as well.
- GM functions exist only in the closure of the user-script wrapper function and are **not attached to `window`** (consistent with Tampermonkey), so page scripts cannot call `GM_*` directly. The bridge still verifies script authentication, origin, and `@grant`; calls without the matching grant are rejected. Manual runs use short-lived per-tab/frame authorization that survives Service Worker restarts.
- `GM_getValue` preserves **synchronous** semantics: the script's storage snapshot is preloaded before execution; `GM_setValue` from other frames/tabs is synchronized into the snapshot via broadcast. Value-change listeners are cleaned up when the script is updated or deleted, or when the tab closes, preventing cross-instance leaks.
- Scripts have all page permissions (read/write DOM, call page APIs). `@connect` only restricts extension-mediated `GM_xmlhttpRequest` / `GM_cookie` and **is not a sandbox**. Only enable trusted scripts.
- `unsafeWindow` equals `window` (the script already runs in the MAIN world).

### Quotas and limits

| Item                                       | Limit / behavior                                      |
| ------------------------------------------ | ----------------------------------------------------- |
| `GM_xmlhttpRequest` text response          | 5 MB                                                  |
| `GM_xmlhttpRequest` binary response        | 20 MB                                                 |
| `GM_xmlhttpRequest` default timeout        | 60 seconds                                            |
| `GM_download` page blob to data URL        | 48 MB                                                 |
| Single `@require` / `@resource` dependency | 10 MB, cached for 7 days (falls back to stale cache)  |
| Single imported `.user.js`                 | 2 MB                                                  |
| GM storage                                 | `chrome.storage.local` quota (about 10 MB by default) |

---

## 6. GM API reference

All APIs below can be declared in `@grant` (legacy or modern form). A Promise-based `GM.*` namespace is also provided; see [6.16](#616-gm-namespace-promise).

### 6.1 Storage

```javascript
GM_getValue(key, defaultValue?)   // synchronous read
GM_setValue(key, value)           // asynchronous write; returns immediately
GM_deleteValue(key)               // asynchronous delete
GM_listValues()                   // returns an array of keys
GM_getValues(keys?)               // array of keys → object; returns all when omitted
GM_setValues(values)              // batch write; returns a Promise
GM_deleteValues(keys)             // batch delete; returns a Promise
```

- Values may be structured-cloneable objects, arrays, numbers, booleans, or null;
- `GM_setValue` updates the local snapshot immediately; writes are serialized in the background to avoid losing concurrent updates;
- Batch APIs acquire the lock once, which suits configuration initialization.

### 6.2 Value change listeners

```javascript
const id = GM_addValueChangeListener(key, (name, oldValue, newValue, remote) => {
  // remote === false: triggered by this frame; true: triggered by another frame/tab
});
GM_removeValueChangeListener(id);
```

- When a value is deleted, `newValue === undefined`;
- Listeners are broadcast to all frames; the originating frame receives `remote: false`;
- The returned id is used to remove the listener.

### 6.3 Resources

```javascript
GM_getResourceText('name'); // text (any MIME is decoded as UTF-8)
GM_getResourceURL('name'); // data:<mime>;base64,... URL
```

Resources are fetched by the extension at script runtime (with cookies), with a 10 MB limit per resource. Undeclared resource names return `null`.

### 6.4 `GM_xmlhttpRequest`

```javascript
const handle = GM_xmlhttpRequest({
  method: 'POST',
  url: 'https://api.example.com/items',
  headers: { 'Content-Type': 'application/json' },
  data: JSON.stringify({ ok: true }),
  responseType: 'json', // 'text' | 'json' | 'arraybuffer' | 'blob' | 'document'
  timeout: 15000,
  anonymous: false, // true → do not send cookies
  nocache: true, // true → cache: no-store
  redirect: 'follow', // 'follow' | 'manual' | 'error'
  overrideMimeType: 'application/xml',
  upload: {
    onprogress(e) {
      /* e.loaded / e.total / e.lengthComputable */
    },
    onload() {},
    onerror(e) {},
  },
  onloadstart() {},
  onreadystatechange(res) {},
  onprogress(e) {
    /* response body download progress */
  },
  onload(res) {},
  onerror(e) {},
  ontimeout() {},
  onabort() {},
  context: anyContext,
});

handle.abort(); // triggers onabort
```

**Request bodies** support `string`, `URLSearchParams`, `FormData`, `ArrayBuffer`, TypedArray, and `Blob`.

**Response object** fields:

| Field                   | Description                                                      |
| ----------------------- | ---------------------------------------------------------------- |
| `status` / `statusText` | HTTP status                                                      |
| `finalUrl`              | URL after following redirects                                    |
| `responseHeaders`       | Raw response header string (separated by `CRLF`)                 |
| `responseText`          | Raw text                                                         |
| `response`              | Value parsed according to `responseType`                         |
| `responseXML`           | `Document` for XML/HTML MIME types or `responseType: 'document'` |
| `mime` / `size`         | MIME type and byte size                                          |
| `readyState`            | Fixed at `4` (on load)                                           |
| `context`               | Returned as-is                                                   |

Notes:

- Only `http:` / `https:` URLs are supported; same-origin requests need no `@connect`; cross-origin requests must declare the hostname in `@connect`;
- Cookies are sent by default (`credentials: 'include'`); `anonymous: true` omits cookies;
- Default timeout is 60 seconds (overridable via `timeout`); `nocache: true` uses `cache: 'no-store'`; `redirect` supports `follow` / `manual` / `error`;
- `binary: true` is equivalent to `responseType: 'arraybuffer'`;
- Upload progress depends on browser support for streaming request bodies; when unsupported, the request automatically retries as a regular request and emits one 100% progress event plus `upload.onload` after upload completes;
- Response limits: 5 MB for text responses and 20 MB for binary responses (`arraybuffer` / `blob` / `binary`); exceeding them aborts the request and throws an error.

### 6.5 `GM_download`

```javascript
const handle = GM_download({
  url: 'https://example.com/file.zip',
  name: '/scripts/file.zip', // path relative to the Downloads directory
  saveAs: false, // true → show Save As (subject to browser settings)
  conflictAction: 'uniquify', // 'uniquify' | 'overwrite' | 'prompt'
  headers: { Referer: 'https://example.com/' },
  timeout: 30000,
  onload(info) {}, // { id, filename, fileSize, mime, url, finalUrl }
  onprogress(info) {}, // { loaded, total, ... }
  onerror(info) {}, // { error }
  ontimeout(info) {},
});

handle.abort();
```

- Supports `http/https/data:` URLs; page `blob:` URLs are first converted to data URLs (limit 48 MB);
- `name` is sanitized and restricted to the Downloads directory;
- If Chrome rejects custom request headers, the download retries once without headers;
- Not restricted by `@connect` (`@connect` only governs `GM_xmlhttpRequest` and `GM_cookie`);
- Requires `@grant GM_download`.

### 6.6 Cookies

```javascript
GM_cookie.list({ url: 'https://example.com/' }).then((cookies) => {});
GM_cookie.list({ domain: 'example.com', name: 'sid' }, (cookies, error) => {});

GM_cookie.set({ url: 'https://example.com/', name: 'theme', value: 'dark' });
GM_cookie.delete({ url: 'https://example.com/', name: 'theme' });
```

- Parameters map directly to `chrome.cookies` query/set fields (`url`, `name`, `domain`, `path`, `secure`, `httpOnly`, `sameSite`, `expirationDate`, `storeId`, etc.);
- Both callback `(result, error)` and Promise styles are supported;
- **Scope restriction**: only the current page's same-origin host (or its parent domain, e.g. `domain: '.example.com'` when the page is on `a.example.com`) or hosts explicitly allowed by `@connect` may be accessed; `url` or `domain` is required, and unscoped reading of all cookies is not supported; unauthorized calls throw `GM_cookie 被同源/@connect 限制拒绝` (rejected by same-origin / `@connect` restrictions);
- The extension already includes the `cookies` permission; no additional authorization is needed.

### 6.7 Tab storage

```javascript
GM_saveTab({ scrollY: 120 }); // save data specific to the current tab
GM_getTab().then((tab) => {}); // read current tab data (default {})
GM_getTabs().then((all) => {}); // { [tabId]: value }, all tabs with data
```

Tab data is cleared automatically when the tab closes. This is suitable for per-tab progress, drafts, and similar state.

### 6.8 Desktop notifications

```javascript
const notification = GM_notification({
  title: 'Task complete',
  text: 'Downloaded 3 files',
  image: 'https://example.com/icon.png', // iconUrl is also supported
  progress: 100, // 0-100; uses a progress notification
  silent: true,
  timeout: 5000, // milliseconds; auto-closes and triggers ontimeout
  onclick() {},
  ondone(byUser) {},
  ontimeout() {},
});

notification.close();
```

- Uses system notifications (`chrome.notifications`); falls back to an in-page notice if creation fails;
- Supported fields: `title`, `text` / `message`, `image` / `iconUrl`, `progress`, `silent`, `timeout`, plus `onclick` (called on notification click, no arguments), `ondone(byUser)`, `ontimeout()`, and `close()`;
- **Known limitations**: `buttons` are not forwarded (they are ignored and button click callbacks never fire); Firefox-specific fields such as `highlight` are also ignored;
- `ondone(byUser)` is called when the notification closes; `ontimeout` takes precedence when the notification closes due to timeout.

### 6.9 New tabs

```javascript
const tab = GM_openInTab('https://example.com/', {
  active: false,
  insert: true, // insert adjacent to the current tab
  incognito: false, // true → try an incognito window, fall back to a normal tab
  setParent: false, // Firefox-only; accepted and ignored here
});

tab.id; // tab id populated asynchronously after creation
tab.closed; // whether the tab is closed
tab.onclose = () => {};
tab.close(); // close the tab
```

- Only `http/https` URLs are supported;
- `onclose` fires when the tab is closed externally.

### 6.10 Network rules

```javascript
const registration = GM_webRequest(
  [
    { selector: '*://ads.example.com/*', action: 'cancel' },
    { selector: '*://example.com/track*', action: 'skip' },
    {
      selector: '*://example.com/api/*',
      action: 'redirect',
      redirect: 'https://api.example.com/',
    },
    {
      selector: '*://example.com/*',
      action: 'modify',
      headers: { 'X-Debug': '1' },
    },
  ],
  (info, action) => {
    // info: { requestId, url, method, type, tabId, frameId, timeStamp, initiator }
    // action: 'cancel' | 'skip' | 'redirect' | 'modify'
  },
);

registration.remove();
```

- `selector` supports `@match`-style patterns, globs, or `/regex/` and is internally converted to Chrome declarativeNetRequest `regexFilter`, so it must be a RE2-compatible regular expression (lookbehind and similar features are unsupported);
- `action`: `cancel` (block), `skip` (allow/whitelist, takes precedence over blocking), `redirect` (redirect), `modify` (set request headers);
- A maximum of 32 rules may be registered per scope; rules are scoped to the tab where the script initiated them, remain bound to the tab across Service Worker restarts, and are cleaned up when the page closes or `remove()` is called.

### 6.11 Clipboard

```javascript
GM_setClipboard('Plain text');
GM_setClipboard('<b>Rich text</b>', 'html');
GM_setClipboard('Text', { type: 'text', mimetype: 'text/plain' });
```

HTML mode writes `text/html` + `text/plain` via `ClipboardItem`; if unsupported by the browser, it falls back to plain text.

### 6.12 Menu commands

```javascript
const id = GM_registerMenuCommand('Open settings', () => openSettings(), 's');
GM_unregisterMenuCommand(id);
```

- Commands are registered in the sidebar's "User Scripts" area and execute when clicked;
- The third argument is an access-key hint (display only);
- A script's menu commands are cleaned up automatically when the script is updated or deleted.

### 6.13 `GM_info`

```javascript
GM_info = {
  scriptHandler: 'Tampermonkey',
  scriptHandlerVersion: '<extension version>',
  scriptWillUpdate: false,
  scriptMetaStr: '// ==UserScript== ...',
  downloadMode: 'browser',
  platform: 'Linux x86_64',
  userAgentData: { brands: [...], mobile: false, platform: 'Linux' },
  script: {
    name, namespace, version, description, author, homepage, icon,
    match: [...], include: [...], exclude: [...], excludeMatch: [...],
    grant: [...], connect: [...], require: [...], resource: [...],
    'run-at': 'document-end', noframes: false,
  },
};
```

`scriptHandler` always reports `Tampermonkey` for compatibility with scripts that check manager identity. `scriptMetaStr` is the corresponding metadata block text.

### 6.14 Other globals

| API                                     | Description                                                   |
| --------------------------------------- | ------------------------------------------------------------- |
| `GM_addStyle(css)`                      | Inserts a `<style>` element and returns it                    |
| `GM_addElement(tag, attrs?, children?)` | Creates and mounts an element; `attrs.style` may be an object |
| `GM_log(...args)`                       | Writes to the console with the `[GM]` prefix                  |
| `unsafeWindow`                          | Equals `window`                                               |
| `window.onurlchange`                    | See [6.15](#615-windowonurlchange)                            |

### 6.15 `window.onurlchange`

```javascript
window.onurlchange = (event) => {
  console.log(event.url, event.oldUrl);
};
```

Fires after `pushState` / `replaceState` / `popstate` / `hashchange` with an event object `{ type: 'urlchange', url, oldUrl }`, for single-page applications (SPAs). Declaring `@grant window.onurlchange` in metadata is recommended (for declaration purposes only).

Note: `onurlchange` is a page-level property; multiple scripts in the same page overwrite each other, so it should be used in only one script.

### 6.16 `GM` namespace (Promise)

`GM.*` maps one-to-one to the legacy APIs and returns Promises:

| Namespace method                                                                | Equivalent API                                 |
| ------------------------------------------------------------------------------- | ---------------------------------------------- |
| `GM.getValue` / `GM.setValue` / `GM.deleteValue` / `GM.listValues`              | `GM_getValue`, etc.                            |
| `GM.getValues` / `GM.setValues` / `GM.deleteValues`                             | Batch storage                                  |
| `GM.getResourceText` / `GM.getResourceUrl`                                      | `GM_getResourceText` / `GM_getResourceURL`     |
| `GM.xmlHttpRequest(details)`                                                    | Resolves with the response; rejects on failure |
| `GM.download(details)`                                                          | Resolves with download information             |
| `GM.notification(details)` / `GM.openInTab(url, options)`                       | Corresponding synchronous APIs                 |
| `GM.cookie.list/set/delete`                                                     | Corresponding `GM_cookie` APIs                 |
| `GM.getTab/saveTab/getTabs`                                                     | Tab storage                                    |
| `GM.addValueChangeListener/removeValueChangeListener`                           | Value listeners                                |
| `GM.addStyle/addElement/setClipboard/registerMenuCommand/unregisterMenuCommand` | Corresponding APIs                             |
| `GM.info` / `GM.log`                                                            | `GM_info` / `GM_log`                           |

```javascript
const data = await GM.xmlHttpRequest({ url: 'https://api.example.com/me', responseType: 'json' });
const theme = await GM.getValue('theme', 'light');
```

---

## 7. Dependencies and resources

### 7.1 `@require`

```text
// @require https://cdn.example.com/lib.js
// @require https://cdn.example.com/plugin.js
```

- Fetched by the extension (with cookies), executed in declaration order before the user script, and may expose globals directly on the page's `window`;
- 10 MB limit per dependency; successful results are cached for 7 days, falling back to the stale cache if refresh fails;
- Fetch failures are logged as warnings and the dependency is skipped without affecting execution of the main script.

### 7.2 `@resource`

```text
// @resource icon https://example.com/icon.png
// @resource config https://example.com/config.json
```

```javascript
const iconUrl = GM_getResourceURL('icon'); // data:image/png;base64,...
const config = JSON.parse(GM_getResourceText('config'));
```

Resources are also cached for 7 days; `GM_getResourceURL` returns a data URL that can be used directly in `<img src>` or `fetch`.

---

## 8. Debugging

- Scripts log to the page console with the `[GM]` prefix;
- The top of the sidebar's "User Scripts" area displays the execution backend: `userScripts` (native) or `debugger` (compatibility mode, with a debugging notice at the top of the browser); the debugger fallback backend has a known limitation in some Chrome versions for child frames (such as cross-process iframes): automatic runs are triggered only by **top-level frame navigation**, and subsequent standalone child-frame navigations do not retrigger them (the native `chrome.userScripts` backend supports child-frame navigation); prefer native `chrome.userScripts` when multi-frame support is needed;
- Manual runs execute immediately and show success/failure notices (silent mode only disables success notices);
- Metadata issues detected during import are listed as warnings in the import result (for example, unimplemented `@grant` entries or unrecognized match rules);
- Failures fetching `@require` / `@resource` output `[UserScripts] @require failed: …`;
- GM bridge timeouts usually mean the bridge script was not injected into the current page: verify that the script is enabled and the current URL matches its rules.

Common errors:

| Symptom                               | Cause                                                                                                                          |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GM bridge timeout`                   | The script executed, but the page lacks the bridge content script (usually a match-pattern issue or a recent extension reload) |
| `GM_xmlhttpRequest 被 @connect 拒绝`  | A cross-origin request did not declare `@connect` (rejected by `@connect`)                                                     |
| `GM_download 需要 @grant GM_download` | The `@grant` declaration is missing (requires `@grant GM_download`)                                                            |
| Invalid `GM_webRequest` rule          | `selector` cannot be converted to a valid regular expression                                                                   |
| Script runs repeatedly in iframes     | `@noframes` is not declared (running in all frames is the default)                                                             |

---

## 9. Tampermonkey compatibility and differences

This section summarizes the compatibility scope, import steps, and differences of the current implementation for Tampermonkey, Greasemonkey, and Violentmonkey-style `.user.js` scripts. Implementation locations: `packages/shared/src/userscript-file.ts` (metadata parsing/serialization), `packages/shared/src/userscripts.ts` (GM compatibility layer and matching), `app/chrome-extension/entrypoints/background/userscripts/index.ts` (background execution and authorization), and `app/chrome-extension/entrypoints/install/App.vue` (install confirmation page).

### 9.1 Supported scope

**The current implementation supports importing, enabling, and running `.user.js` scripts in Tampermonkey format, and exporting scripts in the same format.**

- **Import methods**: Sidebar "User Scripts" → "Import", select a local `.user.js` (≤ 2 MB per file, ≤ 20 at once) or paste source; visiting/downloading a `.user.js` link opens the built-in install confirmation page; the `chrome_user_scripts` tool's `action: "import"` (`text` / `files`) and `action: "export"` use the same implementation. The sidebar and install page display parsed results and warnings before writing and require confirmation, while MCP import returns `imported` and `warnings` directly. Imported scripts are **disabled** by default and must be enabled in the list. Re-importing an existing script with the same "name + namespace" updates it in place (preserving id, enabled state, order, and GM storage). When no `// ==UserScript==` metadata block is present, the entire text is imported as code and marked "manual only"; scripts without `@match` / `@include` are also treated as "manual only".
- **Metadata fields**: `@name` (including `@name:xx` localization), `@namespace`, `@version`, `@description` (including `@description:xx`), `@author`, `@homepageURL` / `@homepage`, `@icon` / `@iconURL` / `@defaulticon` (`http(s)` / `data:` URLs only), `@match` (supports `<all_urls>`; patterns with wildcard hosts or ports are matched at runtime using equivalent regular expressions), `@include` (glob or `/regex/`), `@exclude`, `@exclude-match`, `@run-at` (`document-start` / `document-end` / `document-idle`; `document-body` and other values map to `document-idle`), `@grant` (legacy `GM_xxx` and modern `GM.xxx`), `@connect`, `@require`, `@resource`, `@noframes`, plus the private keys `@chrome-mcp-plus-order` and `@chrome-mcp-plus-manual`. `@updateURL` / `@downloadURL` produce import warnings only and take no effect; unknown keys are ignored.
- **GM APIs (declarable in `@grant`, including the Promise-based `GM.*` namespace)**: `GM_getValue`, `GM_setValue`, `GM_deleteValue`, `GM_listValues`, `GM_getValues`, `GM_setValues`, `GM_deleteValues`, `GM_addValueChangeListener`, `GM_removeValueChangeListener`, `GM_getResourceText`, `GM_getResourceURL`, `GM_cookie`, `GM_getTab`, `GM_saveTab`, `GM_getTabs`, `GM_webRequest`, `GM_download`, `GM_addStyle`, `GM_addElement`, `GM_xmlhttpRequest`, `GM_openInTab`, `GM_notification`, `GM_setClipboard`, `GM_registerMenuCommand`, `GM_unregisterMenuCommand`, `GM_info`, `GM_log`, `unsafeWindow`, and `window.onurlchange` (declared per Tampermonkey convention; no implementation required). `GM_info.scriptHandler` always reports `Tampermonkey`, and `scriptWillUpdate` is `false`.
- **`@grant none`**: The GM compatibility layer is not injected; the script still runs in the MAIN world, but the `GM_*` / `GM.*` / `GM_info` / `unsafeWindow` APIs above are unavailable.
- **Execution model**: Scripts execute in the page's **MAIN world**; without `@noframes`, they run in all frames by default (both automatic and manual runs); once enabled, they match automatically per `@match` / `@include`, while manual runs skip URL matching; commands registered with `GM_registerMenuCommand` appear in the sidebar script row.
- **Dependencies and resources**: `@require` executes before user code in declaration order; `@require` / `@resource` are fetched by the extension with cookies, with a 10 MB limit per item and a 7-day cache (falling back to the stale cache if refresh fails); fetch failures log a warning and skip the item without blocking the main script; `@resource` is exposed as a data URL via `GM_getResourceURL`.
- **GM bridge**: GM functions exist only in the user-script wrapper closure and are not attached to `window`; the bridge verifies script authentication, origin, and `@grant`, and the channel uses per-execution MessagePort encryption and authentication.

### 9.2 Minimal import and usage steps

1. Open sidebar → "User Scripts", click "Import .user.js", and select a Tampermonkey `.user.js` file (or paste source).
2. In the "Import Preview", verify the name, match rules, `@grant` / `@connect`, dependencies, and warnings, then click "Confirm import"; the script is disabled by default.
3. Enable the script's toggle in the list; it then runs automatically on matching pages (if compatibility mode is shown, see the debugger limitation in 9.3).
4. To run it immediately in the current tab, click "Run" (skips URL matching; disabled scripts must be enabled first); registered `GM_registerMenuCommand` commands appear below the script row.
5. To migrate back to Tampermonkey, click "Export"; the resulting `.user.js` can be dragged directly into Tampermonkey / Violentmonkey.

### 9.3 Unsupported or different behavior

| Item                               | Behavior / difference                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic updates                  | `@updateURL` / `@downloadURL` only produce import warnings; updates are neither checked nor applied automatically. Update by re-importing (in-place update for the same name + namespace).                                                                                                                                                                              |
| Cloud sync                         | No cloud sync for scripts, GM storage, or settings; GM storage is kept in `chrome.storage.local`, unencrypted, and subject to the extension storage quota.                                                                                                                                                                                                              |
| Background scripts / `@background` | Unsupported; scripts run only in matching pages (and their frames).                                                                                                                                                                                                                                                                                                     |
| `GM_notification` buttons          | `buttons` are not forwarded, so buttons are not displayed and button click callbacks never fire; supported fields are `title` / `text` / `image` / `iconUrl` / `progress` / `silent` / `timeout` / `onclick` / `ondone` / `ontimeout` / `close()`; `highlight` is ignored; falls back to an in-page notice if system notification creation fails.                       |
| `GM_cookie` scope                  | Only the current page's same-origin host (or its parent domain, e.g. `domain: '.example.com'` when the page is on `a.example.com`) or hosts allowed by `@connect`; `url` or `domain` is required, and unscoped reading of all cookies is unsupported.                                                                                                                   |
| `GM_xmlhttpRequest`                | `http(s)` only; cross-origin requests must declare `@connect`; sends cookies by default (`anonymous: true` omits them); default timeout 60 seconds; 5 MB text / 20 MB binary response limits.                                                                                                                                                                           |
| `GM_download`                      | Supports only `http(s)` / `data:` and page `blob:` (≤ 48 MB); not restricted by `@connect`; retries once without headers if Chrome rejects custom request headers.                                                                                                                                                                                                      |
| `GM_webRequest`                    | Up to 32 rules per registration; `selector` must convert to a RE2-compatible regular expression (lookbehind and similar features are unsupported); rules are bound to the initiating tab and persist across Service Worker restarts; callbacks report only matching requests in that tab; `skip` takes precedence over other actions.                                   |
| `GM_openInTab`                     | `http(s)` only; `setParent` is accepted but ignored (Firefox-only); `incognito` attempts to create an incognito window and falls back to a normal tab on failure.                                                                                                                                                                                                       |
| Install page fetch                 | Does not send cookies (`credentials: 'omit'`); for `.user.js` links requiring authentication, download the file locally in a normal tab first and import it through the sidebar.                                                                                                                                                                                        |
| Multi-frame and manual runs        | Both automatic and manual runs honor `@noframes` / `allFrames`; disabled scripts cannot run (including MCP `action: "run"`); automatic runs in the debugger fallback backend are triggered only by top-level frame navigation and do not retrigger on subsequent standalone child-frame navigations; automatic triggering may fail when DevTools occupies the debugger. |
| Sandbox                            | No isolated sandbox: scripts run with the page's MAIN world privileges; `@connect` only restricts extension-mediated `GM_xmlhttpRequest` / `GM_cookie` and does not restrict page `fetch` / `XMLHttpRequest` or DOM access.                                                                                                                                             |
| `window.onurlchange`               | Page-level singleton property; multiple scripts overwrite each other; triggered by `pushState` / `replaceState` / `popstate` / `hashchange`.                                                                                                                                                                                                                            |
| Upload progress                    | When the browser rejects streaming request bodies, progress degrades to a single 100% event emitted after the request completes.                                                                                                                                                                                                                                        |
| `@run-at`                          | `document-body` and other non-standard values map to `document-idle`.                                                                                                                                                                                                                                                                                                   |
| `GM_info`                          | `scriptHandler` is fixed to `Tampermonkey` and `scriptWillUpdate: false`; it does not reflect real manager update capability.                                                                                                                                                                                                                                           |

---

## 10. Complete examples

### 10.1 Configuration panel, menu command, and persistence

```javascript
// ==UserScript==
// @name         Example: reader mode
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://example.com/articles/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @grant        GM_registerMenuCommand
// @noframes
// ==/UserScript==

GM_addStyle(`
  body.reader-mode article { max-width: 720px; margin: 0 auto; line-height: 1.8; }
`);

function apply() {
  document.body.classList.toggle('reader-mode', GM_getValue('reader', true));
}

GM_registerMenuCommand('Toggle reader mode', () => {
  GM_setValue('reader', !GM_getValue('reader', true));
  apply();
});

apply();
```

### 10.2 SPA route listener

```javascript
// ==UserScript==
// @name         Example: SPA badge
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://app.example.com/*
// @grant        window.onurlchange
// ==/UserScript==

function render() {
  document.title = `[${location.pathname}] ${document.title.replace(/^\[.*?\]\s*/, '')}`;
}

window.onurlchange = render;
render();
```

### 10.3 Dependency library and resource icon

```javascript
// ==UserScript==
// @name         Example: markdown preview
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://example.com/*
// @require      https://cdn.example.com/marked.min.js
// @resource     logo https://example.com/logo.png
// @grant        GM_getResourceURL
// ==/UserScript==

const logo = document.createElement('img');
logo.src = GM_getResourceURL('logo');
logo.width = 24;
document.body.prepend(logo);

const preview = document.createElement('div');
preview.innerHTML = marked.parse('# Hello');
document.body.append(preview);
```

### 10.4 Batch download

```javascript
// ==UserScript==
// @name         Example: batch download
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://example.com/gallery/*
// @grant        GM_download
// @grant        GM_registerMenuCommand
// ==/UserScript==

GM_registerMenuCommand('Download images on this page', async () => {
  const urls = [...document.images].map((img) => img.src).filter((src) => !src.startsWith('data:'));
  urls.forEach((url, index) => {
    GM_download({
      url,
      name: `/gallery/${String(index + 1).padStart(3, '0')}.jpg`,
      onerror: (error) => console.warn('download failed', url, error),
    });
  });
});
```

### 10.5 Request interception and modification

```javascript
// ==UserScript==
// @name         Example: strip tracking
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://example.com/*
// @grant        GM_webRequest
// ==/UserScript==

const registration = GM_webRequest(
  [
    { selector: '*://track.example.com/*', action: 'cancel' },
    { selector: '*://example.com/api/*', action: 'modify', headers: { 'X-Client': 'userscript' } },
  ],
  (info, action) => console.debug('[webRequest]', action, info.url),
);

window.addEventListener('pagehide', () => registration.remove(), { once: true });
```

---

## 11. Release requirements (maintainers)

On each new release, the Release workflow packages the Chinese guide (`docs/USERSCRIPT_GUIDE_zh.md`) as `插件编写手册.md` inside the single integrated release archive `chromabridge-vX.Y.Z.zip`. This file is the English reference version.

- The release process copies `docs/USERSCRIPT_GUIDE_zh.md` to produce `插件编写手册.md`; no `releases/` copy needs to be maintained;
- If GM capabilities are added or removed, update both `docs/USERSCRIPT_GUIDE.md` and `docs/USERSCRIPT_GUIDE_zh.md` before tagging a release;
- Release publishes only the integrated archive, containing the extension package, bridge, `使用说明.md`, this guide, `RELEASE_NOTES.md`, `mcp-config.example.json`, license texts, and `SHA256SUMS.txt`.
