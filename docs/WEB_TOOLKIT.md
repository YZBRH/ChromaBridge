# Web Toolkit

> Language: English | [简体中文](./WEB_TOOLKIT_zh.md)

The Web Toolkit bundles common web debugging and security testing capabilities into ChromaBridge: persistent request-header/redirect rules and CDP interception, User-Agent spoofing, technology detection, proxy, and WebRTC privacy. All page content is processed locally; no page content is uploaded. Technology icons are fetched from the Wappalyzer CDN by icon filename for identified technologies only, falling back to local initial badges on failure.

Entry points: the "Switch Page" floating button at the bottom-right of the sidebar → Network Debugging / Tech Stack Detection / Proxy / WebRTC Privacy under "More Features", or the buttons of the same names in the popup's "More Features" menu. Modules open their corresponding pages directly without passing through the toolkit home cards. The eight entries in "More Features" (Web Editor / Element Annotation / Annotation Management / User Scripts plus the four tool modules) have equal status and can all be dragged, or focused and reordered with Alt+Up/Down; the four modules have distinct colors and icons. The full order is saved locally, and the relative order of modules is synchronized to the "Switch Page" floating menu. Enabled entries show only a small dot in the upper-right corner, and the title bar displays "N enabled".

## Modules

| Module               | Capabilities                                                                                                                                                                                                                                   | Default |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Tech Stack Detection | Wappalyzer-style fingerprints (HTML/meta/script/DOM/HTTP plus JS cookies/response headers/JS globals/XHR resources), official logos, colored category labels, versions, and confidence                                                         | On      |
| Network Debugging    | Multiple profiles: request headers (with User-Agent presets), response header set/append/remove, regex redirects; common presets; CDP request/response interception; Request Workbench (cURL/raw message/history); site groups and match scope | Off     |
| Proxy                | Proxifier-style: proxy server list + ordered routing rules; proxy pools with round-robin/random rotation, FOFA import, and health checks; HTTP/SOCKS + authentication, exit IP test                                                            | Off     |
| WebRTC Privacy       | `webRTCIPHandlingPolicy` policy + page-level blocking (feature probing / device enumeration / additional objects) + local ICE leak detection + browserleaks.com/webrtc link                                                                    | Off     |

"Pause all" at the top temporarily clears all rules, restores the system proxy and default WebRTC policy, and unregisters injected scripts while retaining configuration.

### Request header presets

"Network Debugging → Presets" provides HackerBar-style common rules that can be deduplicated and appended to the current profile in one click:

- Remove security restrictions (CSP / X-Frame-Options / XCTO / COOP / COEP)
- Allow all CORS
- Disable caching (request + response)
- Spoof origin and client IP (Referer / X-Forwarded-For / X-Real-IP / X-Forwarded-Host)
- Harden security headers (CSP / HSTS / XFO / XCTO / Referrer-Policy)
- Force HTTPS redirects

### Interception (basic MITM)

"Network Debugging → Intercept" pauses requests for the current tab based on the CDP Fetch domain over `chrome.debugger`:

- The request phase shows only one editable "Request Message" editor (full request line + request headers + body); forwarding parses the current complete message instead of splitting it into separate method/URL/header/body fields.
- When "Intercept responses" is enabled, the response phase shows only an editable "Response Message" editor (full status line + response headers + response body), which is released after modification; when response interception is disabled, no empty response panel appears. Clicking "Forge response" in the request phase switches to response-message editing and returns directly without contacting the server.
- Auto-release mode records traffic information (method, URL, resource type, request/response phase, status code, and time); the most recent 200 entries can be viewed in the "Auto-released traffic" list.
- The pause queue has a fixed default height (draggable at the bottom, up to 55vh) so incoming request/response messages do not keep pushing content out of view; the queue limit is 50 entries, beyond which requests are released automatically; batch actions include "Forward all" and "Drop all".
- **Yakit-style processing mode**: manual hijacking (pause all matching traffic) or auto-release (release and count by default, pausing only requests matching "hijack" rules). Rules match full-URL wildcards from top to bottom; the filter's excluded domains, request methods, and resource types take precedence.
- URL filters without `*` are automatically treated as `*value*`, and the result displays the effective filter expression; after changing filters or the response switch, a "Configuration not applied" notice appears, allowing interception to be restarted in one click; canceling the restart retains the current configuration.
- Unapplied configuration drafts are stored in `chrome.storage.session` (per tab) and can be restored after closing and reopening the sidebar or switching panel contexts; stopping, switching tabs, closing the target page, or stopping the background clears drafts.
- Switching tabs automatically stops interception for the previous tab; non-http(s) requests (such as extension resources and `data:`) are released immediately and do not enter the queue.
- When rewriting request/response bodies, if the original headers contain `Content-Length`, it is automatically synchronized to the UTF-8 byte length to avoid hangs or truncation from length mismatches.
- Raw messages are reconstructed with HTTP/1.x CRLF line endings while body content is preserved as-is; the editor only normalizes header line endings and does not rewrite CRLF in the body, multipart boundaries, or near-binary text.
- Binary or non-UTF-8 (such as GBK) bodies do not enter the text editor; direct forwarding preserves the original bytes to avoid corruption from decoding and re-encoding.
- Passing a response through unchanged sends only the requestId, preserving duplicate response headers (such as multiple `Set-Cookie` headers or custom headers with the same name); headers are resent as edited only after editing.
- Interception state is kept in memory; the session becomes invalid after an extension background restart, and the panel prompts to restart.

## Request Workbench (Network Debugging → Request)

- Supports `GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS`; the parameter table is appended to the URL automatically; request headers and bodies have visual editors.
- "Read current page" starts an on-demand short-lived capture for the current tab (60 seconds by default, 120 seconds maximum): only while the capture session is active does `chrome.webRequest` record the main document request's method, URL, query parameters, and **request body**, and synthesize a valid raw message (the request line starts with `/path?query` and `Host` / `Content-Length` are added). No request data is retained outside the session; after a successful read, capture stops immediately and the body is discarded. If the page loaded before capture was enabled, the panel prompts to reload the page and read again. Binary bodies are not placed in text boxes and a notice is shown.
- Request headers are captured with their original values: `Cookie` / `Authorization` / `Proxy-Authorization` / `X-Api-Key`, etc., are filled into the editor verbatim and written to `chrome.storage.session`; capture records are cleared on navigation, tab close, session expiry, or completion of the read.
- cURL import/export; "Raw Message" accepts a complete HTTP request and parses it into the basic mode. History saves and restores the raw request and response messages for each request (response bodies are retained up to 128 KB and marked when truncated). When the request line contains only a path, it is combined with the `Host` request header to form a full URL; a missing `Host` produces an explicit error.
- Addresses without a scheme such as `localhost` / `127.x` / `[::1]` default to `http://`; other hosts default to `https://`.
- cURL import supports line continuations, `-u` Basic authentication, `-I`, `-X`, `-G`, `-L`, `-m/--max-time` (`0` means unlimited, capped at 120s in practice), `-A`, `-b`, multiple `-d`, the three `--data-urlencode` forms, `--json`, `--oauth2-bearer`, and `--url-query`, and correctly handles `--opt=value`, combined short options, and empty quoted arguments; `-G` falls back to GET only when `-X/-I` is not explicitly specified.
- cURL features that browsers cannot reproduce (`-F` forms, `-T` uploads, `-d @file` local files, proxy/DNS/client certificates, TLS verification/version, Digest/NTLM/Negotiate authentication, `--retry`/`--connect-timeout`/`--limit-rate`, etc.) produce an explicit "ignored/sent literally" notice instead of being dropped silently; unknown long options are consumed as "option + value" with a notice, and the value is never treated as the target URL.
- `-r/--range` generates a `Range: bytes=…` header; `-e/--referer` and `-A` import the corresponding headers, but browsers forbid page scripts from setting `Referer`/`User-Agent`, so an explicit warning is shown when sending. `-X` takes precedence over `-I` regardless of argument order, and `-G` falls back to GET only when no method is explicitly specified.
- Duplicate query parameters use append semantics (for example, `?tag=a&tag=b` followed by another `tag=c` row), rather than keeping only the last value.
- Browsers forbid page scripts from setting `Cookie`, `Host`, `Referer`, `Content-Length`, `Origin`, and similar request headers; these are ignored with a warning in the response area, and cookies use the extension's own cookie store.
- Responses are decoded according to `charset` and measured in bytes; binary responses show a notice that display may be incomplete. `fetch` does not expose Set-Cookie, and duplicate response headers may be merged.
- The response area shows status code, elapsed time, and byte size, with separate body/response-header panes, automatic JSON formatting, copy, and Save As; responses over 2 MB are streamed with truncation and a notice.
- The most recent 20 requests are kept in session history (method, URL, headers, body, follow redirects, and timeout) and can be clicked to refill; corrupt or old-format entries are ignored without breaking panel rendering.
- **API collections and environments**: requests can be saved to collections (up to 50 collections, 200 entries each, 512 KB per body, 2 MB total per collection), with environment variables (up to 30 environments, 100 variables each); `{{var}}` is substituted in URLs, request headers, and text bodies, unresolved variables produce a notice and are sent literally (an unresolved variable in the URL blocks sending). Collection export includes raw content (including Authorization/Cookie/token); import limit is 5 MB.
- **Replay confirmation and response diff**: POST/PUT/PATCH/DELETE replay asks for confirmation; up to two historical responses can be compared with each other, or one historical response with the current response, showing differences in status code, response headers, and body.
- The response area shows "Full Message" by default (status line + all response headers + blank line + response body), with a toggle between body and response-header views. "Open response in page" navigates the **current target tab being viewed** to the request URL (both the address bar and history use that URL, equivalent to typing the URL), while using CDP to intercept this navigation and fill in the response actually received by the sent request, so custom methods/headers/bodies remain effective and do not degrade to the browser's default GET; it does not use an extension viewer or a new blob tab. If the debugger is occupied, it falls back to direct navigation with a notice that the response may differ. If the request times out or is unreachable and no response is captured, navigation still goes to that URL as-is and lets the browser display its own result page, rather than showing a fetch error such as `Failed to fetch` in the panel. The auto-open switch after sending uses the same path.
- Raw messages and intercepted messages use a syntax-highlighted editor (method/URL/status code/header names and values/JSON/HTML).
- Requests are initiated by the extension and carry the current site's cookies; use only on trusted addresses.

## HAR Export/Import (Network Capture)

- `chrome_network_capture` supports `export_har` / `import_har` (HAR 1.2); the sidebar's Network Debugging capture/interception workbench provides corresponding entry points, allowing export after capture stops or import of a HAR into the workbench for replay/viewing.
- Export/import preserves cookies, Authorization, tokens, and bodies verbatim (no redaction).
- Import supports an inline HAR object (`har`, max 5 MB), a bridge-allowlisted path (`filePath`), or an HTTPS URL (`fileUrl`, downloaded to the bridge upload directory before import).
- Read-only mode allows only `export_har`; `import_har` is a write operation and is rejected.
- **WebSocket / GraphQL capture**: the Debugger backend captures WebSocket sessions and frames by default (`includeWebSockets` defaults to true; `maxFrameBytes` defaults to 2,048, `maxTotalFrameBytes` defaults to 262,144, and `fullFrames` retains complete frames still subject to the total limit), and identifies GraphQL operations from requests; the webRequest backend cannot observe frames. Frames and request bodies are constrained by the total byte budget (content is preserved verbatim).

## Technology Stack Display

- Modeled on Wappalyzer: displayed grouped by category, preferring official Wappalyzer technology icons (fetched on demand and cached as Blobs to avoid COEP restrictions); offline, missing, or failed loads fall back to colored initial badges. Version, category, and confidence dots are also shown.
- Category names are displayed in Chinese (for example "Web 服务器", "JavaScript 框架", and "内容管理系统（CMS）"); proper names such as technology names, versions, and official websites retain their original text.
- Clicking any technology opens details with category, confidence, and official website link; the official English description is collapsed by default and can be expanded when needed.
- Search supports technology names, English categories, Chinese categories, and versions.
- **Detection evidence**: evidence sources include HTML/meta/scripts/DOM/HTTP/JS globals, CSSOM (including same-origin and open Shadow DOM), same-origin probing, `robots.txt`, resources, and shadow DOM; this detects CSS-only frameworks (such as Tailwind / NextUI / HeroUI / MUI), Magento probing, and Shoporama robots. Response headers are merged across Chrome `documentId` variants, and results are isolated by document snapshot; scans run in batches within a time budget, and icon cache uses v2.
- **Known limitations**: DNS and certificate-issuer evidence are not yet integrated.
- **Exclusion list**: a single long text box maintains domains or IPs excluded from detection, one per line (spaces/commas are also supported); entering `example.com` excludes its subdomains as well, and `*.example.com` is normalized to `example.com`. Leaving it empty means no exclusions. When not editing, it collapses into a summary chip; click "Edit" to expand, with "Add current site" and "Save exclusions".

## WebRTC Privacy

- **IP policy**: disable non-proxied UDP (recommended) / default public interface only / browser default, applied to the entire browser profile.
- **Page-level blocking**: block WebRTC feature probing (`RTCPeerConnection` / `getUserMedia`), block media device enumeration, and block additional objects (`RTCIceCandidate` / `RTCDataChannel` / `RTCConfiguration`). Refresh the page after changes.
- **Leak test**: locally collect ICE candidates once, mark private/public/hidden addresses, and query the current exit IP; after saving the policy, run the local test first, then open `https://browserleaks.com/webrtc` for cross-validation.

## Site Groups and User-Agent

`User-Agent` is managed as an ordinary request header; there is no separate global UA or per-group UA:

- **Request headers**: the "Network Debugging → Rules → Request headers" table can add or remove `User-Agent` rows directly; below the table is a shortcut entry of the same name showing the current value with "Choose UA preset" and "Remove".
- **Presets**: the User-Agent area at the top of "Network Debugging → Presets" provides 374 UA presets (filterable by browser family / platform / mobile). Selecting one writes it to the current configuration's `User-Agent` request header (`set`) and enables network rules; it can still be changed afterward in "Rules → Request headers" for `set`/`append`/`remove`, match scope, and URL filtering.
- **Match scope**: the `User-Agent` request header is subject to the current configuration's "Apply to site groups", excluded domains, resource types, and URL filtering just like other request headers; when no group is selected, it applies to all sites. Site groups only maintain name/targets/enabled state/order.
- **navigator synchronization**: on sites matching the `User-Agent` header, the page's `navigator.userAgent` is synchronized to that value; disabling "Also override page navigator" in "Rules → Request headers" modifies only the request header. `append` produces the native UA plus a suffix; `remove` removes the UA header and lets navigator fall back to native.
- **URL filtering**: uses the same semantics as DNR (`*` wildcard, `^` separator, `||` domain anchor, `|` start/end anchor); `*.domain` matches both the domain itself and subdomains; CIDR targets do not participate in UA/navigator overrides.
- **Legacy settings**: when legacy global/group UA settings are still enabled, a cleanup entry appears in the "Request headers" section; when request headers and legacy settings coexist, request headers take precedence.
- `Sec-CH-UA*` client hints are synchronized only for `set`; `append` preserves the browser's native `Sec-CH-UA*` value (the UA string is not a valid brand list), which is a known boundary.
- Refresh the page after changes for request headers (including `Sec-CH-UA*`) and page `navigator.*` to update together.

## Match Scope

"Network Debugging → Rules → Match scope" determines which requests the current profile's request headers/response headers/redirects apply to:

- **Apply to site groups**: selecting no group (or "All sites (default)") applies globally; selecting groups restricts to those groups' domains/IPs; a group whose list is `*` also applies globally.
- **Matching semantics of `*.`**: DNR's `requestDomains` cannot express "subdomains only", so `*.example.com` in Network Debugging matches both `example.com` and its subdomains; `*.` in proxy routing rules likewise matches the domain itself and its subdomains (preventing the primary domain from bypassing directly); to restrict to subdomains only, list specific subdomains explicitly.
- **URL filter / excluded domains**: adds URL matching and exclusion constraints on top of the group scope.
- **Resource types**: applies only to checked request types (`main_frame`, `xmlhttprequest`, `script`, `image`, etc.); unchecked means all.
- **localhost / 127.0.0.1**: excluded by default to protect the MCP bridge; applies only after being checked.
- After selecting groups, redirect rules use the groups' plain domains, `*.domain` base domains, and IPs for restriction; CIDR and complex wildcards cannot restrict hosts in redirect rules and are used only for request/response headers.

## Proxy Servers and Routing Rules

Inspired by Proxifier's Proxy Servers / Proxification Rules:

- **Proxy servers**: centrally maintain HTTP/HTTPS/SOCKS4/SOCKS5 servers (host, port, optional authentication). Any one can be selected as the "default server".
- **Routing rules**: match domains/IPs from top to bottom and stop at the first match. Choosing the "Proxy" action allows selecting "Default proxy", any proxy server, a proxy chain, or a proxy pool; when unspecified, the default egress is used (enabled proxy pool first, otherwise the default server). Rule cards are collapsed by default; click "Edit" to expand.
- **Proxy chains**: the chain itself has no host/port/authentication inputs; it assembles existing "proxy servers", "proxy pools" (using current members), or "other proxy chains" in order into 2–10 nodes, reorderable up/down; self-references and cycles are forbidden, and nested chains expand into actual hops. A browser connection supports only one proxy at a time, so chains are completed by the bridge establishing a local relay; the bridge must be running and paired. When not running, unpaired, nodes are missing, or the chain is disabled, related rules **fail closed** and report it in proxy status. Each actual hop connection and handshake has a 10-second timeout, returning 502 on failure.
- **Default rule**: a new configuration includes an ordinary "Default" rule—direct action, with wildcard `*` for the domain/IP list. Like other rules, it can be edited, reordered, disabled, or deleted; newly created specific rules are automatically inserted before this wildcard rule. After deletion, traffic matching no rule goes direct.
- Targets support domains (including subdomains), exact IPs, `*` / `?` wildcards, and IPv4 CIDR (such as `10.0.0.0/8`); `localhost` / `127.0.0.1` / `::1` always go direct.
- When rules exist, a PAC routes traffic; when no rules are effective, all traffic goes direct. Disabling the module restores the system proxy.
- "Exit IP test" requests the test URL and timeout using the saved effective configuration; if the test address matches a direct rule, matches no rule, is a loopback address, or matches an invalid rule, a notice such as "tested a direct egress" appears next to the result. When a proxy is actually in effect, a capsule notice reading "Browser traffic is being forwarded through a proxy" appears at the bottom-right of pages (dismissible per page; not shown for loopback addresses or all-direct configurations); extension requests also pass through the proxy, and WebRTC protection remains active.

### Proxy Pools

- Multiple proxy pools can be created; members support `http/https/socks4/socks5://[user:pass@]host:port`, or `host:port` can be pasted directly (defaults to http).
- Strategies: manual / round-robin / random; rotation intervals: 30s / 1min / 5min / 15min. Automatic rotation runs via extension alarms (minimum granularity about 30 seconds) and switches the exit for the entire browser.
- After enabling a pool, proxy rules with "no server specified" in other rules use the pool's current member; clicking "Proxy all traffic with this pool" changes the default `*` rule to proxy and selects this pool.
- Each member can be health-checked individually; "Test all" checks only the first 25 by default and asks for confirmation, with "Continue all" for the rest; health checks serially switch the browser proxy temporarily and restore it, marking only failed members. "Delete failed (N)" removes all members marked failed at once.
- **Test configuration**: "Exit IP test URL" and "Test timeout (500–60000ms)" are used for both pool member health checks and exit tests.
- **FOFA proxy pool**: provide a FOFA API Key, country/region, and query syntax (default `protocol="socks5"`); country/region is selected from a dropdown with 50+ common options (including China). The pagination cursor is stored in the pool: each fetch continues from the previous page and skips existing members, up to 5 pages/500 entries, automatically health-checking the first 20; when an entire page already exists in the pool, the advanced cursor is retained and the user is prompted to fetch again; changing country/region replaces the previous condition instead of adding to it; rate limits on free accounts prompt to try again later. The API Key is stored in plaintext in extension local storage.

## Permissions and Security

- `declarativeNetRequestWithHostAccess`: request headers, response headers, redirects, and UA rules.
- `proxy` + `webRequestAuthProvider`: proxy switching and proxy authentication (`proxy` is not an optional Chrome permission).
- `privacy` (**requested on demand**): the sidebar requests this permission only when the WebRTC module is enabled.
- `debugger`: interception temporarily attaches a debugger to the target tab and requires no additional permission.
- **Loopback protection**: network rule request headers/redirects exclude `localhost` / `127.0.0.1` by default; the proxy-generated PAC always sends loopback addresses direct to avoid cutting off the MCP bridge (`ws://127.0.0.1`).
- Rule priority: Web Toolkit dynamic rules (priority 100) take precedence over user-script [`GM_webRequest`](./USERSCRIPT_GUIDE.md#610-network-rules) session rules (priority 2–3).
- Proxy passwords are stored in plaintext in `chrome.storage.local` and are visible only locally.
- Interception pauses page requests and may temporarily hang the page; do not stay on untrusted pages for long, and stop interception when finished.

## Side Effects and Refresh

- Request/response headers, UA, redirects, proxy, and WebRTC IP policy take effect immediately for subsequent requests; already-open pages usually need a refresh for in-page `navigator` to synchronize.
- Tech Stack Detection runs when the page is idle and scans only top-level-frame http/https pages; results are stored in `chrome.storage.session` and validated against the URL after navigation.
- Interception state is kept in memory; interception must be restarted after an extension background restart.

## MCP Tools

| Tool                 | Main actions                                                        |
| -------------------- | ------------------------------------------------------------------- |
| `chrome_http_rules`  | `list` / `upsert` / `delete` / `activate` / `set_enabled` / `clear` |
| `chrome_user_agent`  | `get` / `set` / `clear` / `list_presets`                            |
| `chrome_detect_tech` | `get` / `detect` / `settings_get` / `settings_set` / `clear`        |
| `chrome_proxy`       | `status` / `set` / `clear` / `test`                                 |
| `chrome_webrtc`      | `status` / `set`                                                    |

In read-only mode, `chrome_http_rules list`, `chrome_user_agent get/list_presets`, `chrome_detect_tech get/detect/settings_get`, `chrome_proxy status`, and `chrome_webrtc status` remain available; other write operations are rejected. Tool results are not redacted and return request headers (including Authorization, Cookie, etc.) and proxy configuration (including passwords/FOFA Key) verbatim. Interception currently provides only the sidebar UI and is not exposed as an MCP tool.

## Data and Sources

See [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) at the repository root for details:

- Technology fingerprints: Wappalyzer community dataset (7,699 entries) + 8 proprietary fingerprints (Tencent Aegis, Beacon, EWP, Image Statistics, and Galileo; Huawei Cloud WAF; Alibaba Cloud WAF; Baidu Cloud Acceleration), GPL-3.0.
- UA presets: User-Agent Switcher and Manager 0.7.3.
- Interaction and rule models for request headers/proxy/WebRTC reference ModHeader, FoxyProxy, and WebRTC Protect; the code is an independent implementation.
