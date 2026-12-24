# 霁桥 ChromaBridge 用户脚本（插件）编写手册

> 语言：[简体中文](./USERSCRIPT_GUIDE_zh.md) | [English](./USERSCRIPT_GUIDE.md)

适用版本：**霁桥（ChromaBridge）≥ 1.0.0**。

本手册描述霁桥的用户脚本系统，包括 `.user.js` 的编写、导入与调试方法，以及全部 GM API、匹配规则、运行模型和已知限制。用户脚本以页面 **MAIN world** 身份运行，并通过扩展内置的桥接层提供与 Tampermonkey 兼容的 GM 接口。**支持导入并运行 Tampermonkey / Greasemonkey 格式的 `.user.js` 脚本**，导出文件也可直接在 Tampermonkey / Violentmonkey 中使用；兼容范围与差异见[第 9 节](#9-tampermonkey-兼容性与差异)。

---

## 目录

1. [快速开始](#1-快速开始)
2. [安装与运行方式](#2-安装与运行方式)
3. [元数据参考](#3-元数据参考)
4. [匹配与执行顺序](#4-匹配与执行顺序)
5. [运行模型与安全边界](#5-运行模型与安全边界)
6. [GM API 参考](#6-gm-api-参考)
7. [依赖与资源](#7-依赖与资源)
8. [调试](#8-调试)
9. [Tampermonkey 兼容性与差异](#9-tampermonkey-兼容性与差异)
10. [完整示例](#10-完整示例)
11. [发布要求（维护者）](#11-发布要求维护者)

---

## 1. 快速开始

一个最小的用户脚本：

```javascript
// ==UserScript==
// @name         Example: hide promo banner
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @description  隐藏示例站点顶部的推广条
// @match        https://example.com/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  const banner = document.querySelector('.promo-banner');
  if (banner) banner.remove();
})();
```

使用 GM 接口前，应在元数据中声明 `@grant`：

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

GM_registerMenuCommand('切换主题', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  GM_setValue(KEY, next);
});
```

导入后脚本默认处于**停用**状态；应在侧边栏「用户脚本」中确认权限并启用。

---

## 2. 安装与运行方式

### 2.1 侧边栏导入

侧边栏 →「用户脚本」→「导入」：

- 选择本地 `.user.js` 文件（Tampermonkey / Greasemonkey 格式；单文件上限 **2 MB**，一次最多 **20 个**）；
- 或直接粘贴脚本源码导入。

导入前会展示解析结果与警告，确认后才写入。导入的脚本默认**停用**，启用后才会按规则自动运行。导入的脚本仅在已有「同名 + 同 namespace」的导入脚本上原地更新，并保留 id、启用状态、顺序与 GM 存储。

### 2.2 从链接安装（`.user.js` URL）

访问以 `.user.js` 结尾的 http(s) 链接，或下载此类文件时，浏览器会打开扩展内置的**安装确认页**：

- 展示脚本名称、版本、作者、匹配/排除规则、`@require` / `@resource`、GM 权限、警告与源码预览；
- 点击「安装」后导入（默认停用）；勾选「安装后立即启用」可在导入后直接启用。

该拦截仅针对路径以 `.user.js` 结尾的 URL，以及指向这类 URL 的下载；扩展自身导出的 `.user.js` 不会被拦截。安装页抓取脚本 URL 时**不携带 Cookie**（`credentials: 'omit'`）；需要登录才能下载的脚本，应先在普通标签页下载到本地，再通过 2.1 导入。

### 2.3 运行方式

| 方式     | 说明                                                                                        |
| -------- | ------------------------------------------------------------------------------------------- |
| 自动运行 | 启用后按 `@match` / `@include` / `@exclude` 在页面加载时执行                                |
| 手动运行 | 侧边栏脚本行的「运行」按钮，绕过 URL 匹配，在当前标签页执行                                 |
| 多 frame | 未声明 `@noframes` 时默认在所有 frame 中执行（自动与手动一致；调试器回退后端见第 8 节限制） |
| 静默模式 | 侧边栏「静默执行」开关关闭每次运行后的完成提示，不影响脚本本身                              |

手动运行的 GM 授权按「脚本 + 标签页（+ frame）」记入 `chrome.storage.session`，Service Worker 重启后仍有效，标签页关闭即清理；声明 allFrames 的脚本会获得覆盖该标签页所有 frame 的授权。

---

## 3. 元数据参考

元数据块格式与 Tampermonkey / Greasemonkey 一致：

```javascript
// ==UserScript==
// @name ...
// ==/UserScript==
```

### 3.1 支持的键

| 键                                    | 说明                                                                                        |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| `@name`                               | 脚本名称；支持本地化写法 `@name:zh-CN 名称`、`@name:en Name`，按浏览器语言选择              |
| `@namespace`                          | 命名空间，用于识别「同一个脚本」以便原地更新                                                |
| `@version`                            | 版本号，仅展示，不参与自动更新                                                              |
| `@description`                        | 描述；同样支持 `@description:xx` 本地化                                                     |
| `@author`                             | 作者                                                                                        |
| `@homepageURL` / `@homepage`          | 主页，展示于 `GM_info.script.homepage`                                                      |
| `@icon` / `@iconURL` / `@defaulticon` | 图标（`http(s)` / `data:` URL），显示在侧边栏脚本列表与安装页                               |
| `@match`                              | Chrome 匹配模式，可多行；`<all_urls>` 等价 `*://*/*`                                        |
| `@include`                            | 额外包含规则：glob、`/正则/`；语法不受 Chrome 限制                                          |
| `@exclude`                            | 排除规则：glob、`/正则/` 或 `@match` 风格模式                                               |
| `@exclude-match`                      | Chrome 风格的排除匹配模式                                                                   |
| `@run-at`                             | `document-start` / `document-end` / `document-idle`（`document-body` 归入 `document-idle`） |
| `@grant`                              | 声明使用的 GM API；旧式 `GM_xxx` 与新式 `GM.xxx` 均可                                       |
| `@connect`                            | 允许 `GM_xmlhttpRequest`（及 `GM_cookie`）跨域访问的主机，可多行                            |
| `@require`                            | 运行前加载并执行的远程 JS，可多行，按声明顺序                                               |
| `@resource`                           | 通过 `GM_getResourceText` / `GM_getResourceURL` 读取的远程资源，格式 `@resource 名称 URL`   |
| `@noframes`                           | 只在顶层 frame 运行；不写则默认所有 frame                                                   |
| `@chrome-mcp-plus-order`              | 私有键：自动运行顺序，数值小的先执行                                                        |
| `@chrome-mcp-plus-manual`             | 私有键：仅手动运行，导出时自动写入                                                          |

未知元数据（如 `@license`、`@antifeature`）会被忽略；`@updateURL` / `@downloadURL` 会给出警告但不会自动更新。

### 3.2 `@grant` 写法

以下两种写法等价，推荐使用新式写法：

```text
@grant GM.getValue
@grant GM.setValue
```

```text
@grant GM_getValue
@grant GM_setValue
```

`@grant none` 表示不使用 GM API：此时不会注入 GM 兼容层，脚本仍以 MAIN world 运行，但 `GM_*` / `GM.*` / `GM_info` / `unsafeWindow` 均未定义，应直接使用 `window` / `document` 等页面对象。

原生窗口能力按 Tampermonkey 约定声明即可，无需在扩展侧实现：`window.close`、`window.focus`、`window.onurlchange`。

旧式 `GM_xxx` 与新式 `GM.xxx` 两种 `@grant` 写法都受支持；未知的 `GM_*` / `GM.*` grant 会在导入时给出警告，调用时抛错。

### 3.3 `@connect`

`GM_xmlhttpRequest` **同源请求始终允许**；跨域请求必须列在 `@connect` 中：

```text
@connect api.example.com
@connect *.example.com
@connect *
```

- `*.example.com` 同时匹配 `example.com` 与任意子域；
- `*` 允许全部主机；
- 可带 scheme 或端口，匹配时只看主机名；
- 未授权时请求会抛出错误：`GM_xmlhttpRequest 被 @connect 拒绝：…`；
- `GM_cookie` 同样受 `@connect` 约束：除当前页同源主机（或其父域）外，访问其他主机必须在 `@connect` 中声明；
- `@connect` 不限制 `GM_download`，也不限制脚本直接使用页面 `fetch` / `XMLHttpRequest`。

---

## 4. 匹配与执行顺序

### 4.1 匹配

- 有 `@match` / `@include` 时按「任一包含命中 且 未命中任何排除」运行；
- 只有排除规则、没有包含规则时视为手动脚本；
- 没有 `@match` / `@include`（且未手动指定 `matchType`）时，脚本为**手动运行**；
- `@match` 支持 Chrome 语法；包含通配符主机或端口的 Tampermonkey 风格模式（如 `*://*iwara*/*`、`https://host:8443/*`）会在运行时按等效正则匹配；
- `@include` 同时支持 glob 与 `/regex/`；`@exclude` / `@exclude-match` 在运行时统一编译为正则排除。

### 4.2 顺序与时机

- 同一触发时机下按 `order` 升序执行（默认 100，可在侧边栏拖拽调整）；
- `document-start` 时 DOM 可能尚未构建，适合拦截请求、提前打补丁；
- `document-end` / `document-idle` 适合操作 DOM；
- 自动运行按「标签页 + 时机 + URL」限频，避免导航抖动导致重复执行。

---

## 5. 运行模型与安全边界

- 脚本通过 `chrome.userScripts` 在页面 **MAIN world** 执行；不可用时回退到 CDP 调试器注入（会出现调试横幅）。两种后端都支持多 frame，但调试器回退后端的自动触发只由顶层 frame 导航驱动（见第 8 节）。
- GM 调用链：脚本（MAIN world）通过每次执行独立的 `MessagePort` ↔ 桥接内容脚本（扩展隔离世界）↔ 后台 Service Worker。桥接只在存在 GM 脚本时按需注入；`window.postMessage` 只承载不含任何秘密的握手信号（实例 ID + 一次性随机 challenge）。
- **端口加密**：页面可以监听 `window.postMessage` 并抢到被转移的 `MessagePort`，因此端口上的每一帧都是密文。脚本先用「共享 token + 随机 challenge」派生的密钥发送认证 hello；桥接确认后生成该次执行专属的通道密钥，并用握手密钥加密回传。之后所有请求、响应、事件、菜单命令都用通道密钥做 HMAC-SHA-256 加密 + 认证，并带严格递增的方向序号：页面既无法解密，也无法伪造或重放。实现不依赖 `crypto.subtle`，在 http 页面同样生效。
- GM 函数只存在于用户脚本包装函数的闭包里，**不会挂到 `window`**（与 Tampermonkey 一致），因此页面脚本无法直接调用 `GM_*`。桥接仍会校验脚本鉴权、来源与 `@grant`；未声明对应 grant 的调用会被拒绝。手动运行使用按标签页/帧的短期授权，跨 Service Worker 重启保留。
- `GM_getValue` 保留**同步**语义：运行前预加载该脚本的存储快照；其他 frame/标签页的 `GM_setValue` 会通过广播同步到快照。脚本更新、删除或标签页关闭时，对应的值变化监听会被清理，不会跨实例泄漏。
- 脚本拥有页面的全部权限（可读写 DOM、调用页面 API）。`@connect` 只约束扩展代发的 `GM_xmlhttpRequest` / `GM_cookie`，**不是沙箱**。仅应启用可信脚本。
- `unsafeWindow` 等于 `window`（脚本本来就在 MAIN world 中运行）。

### 配额与上限

| 项目                                | 上限 / 行为                                 |
| ----------------------------------- | ------------------------------------------- |
| `GM_xmlhttpRequest` 文本响应        | 5 MB                                        |
| `GM_xmlhttpRequest` 二进制响应      | 20 MB                                       |
| `GM_xmlhttpRequest` 默认超时        | 60 秒                                       |
| `GM_download` 页面 blob 转 data URL | 48 MB                                       |
| `@require` / `@resource` 单个依赖   | 10 MB，缓存 7 天（失败回退旧缓存）          |
| 导入单个 `.user.js`                 | 2 MB                                        |
| GM 存储                             | `chrome.storage.local` 配额（默认约 10 MB） |

---

## 6. GM API 参考

以下所有 API 都可以在 `@grant` 中声明（旧式或新式）。同时提供 Promise 化的 `GM.*` 命名空间，见 [6.16](#616-gm-命名空间promise)。

### 6.1 存储

```javascript
GM_getValue(key, defaultValue?)   // 同步读取
GM_setValue(key, value)           // 异步写入，立即返回
GM_deleteValue(key)               // 异步删除
GM_listValues()                   // 返回 key 数组
GM_getValues(keys?)               // keys 数组 → 对象；省略则返回全部
GM_setValues(values)              // 批量写入，返回 Promise
GM_deleteValues(keys)             // 批量删除，返回 Promise
```

- 值可以是可结构化克隆的对象/数组/数字/布尔/null；
- `GM_setValue` 立即更新本地快照，写入由后台串行化，避免并发丢失；
- 批量接口一次加锁完成，适合初始化配置。

### 6.2 值变化监听

```javascript
const id = GM_addValueChangeListener(key, (name, oldValue, newValue, remote) => {
  // remote === false：本 frame 触发；true：其他 frame / 标签页触发
});
GM_removeValueChangeListener(id);
```

- 删除值时 `newValue === undefined`；
- 监听对所有 frame 广播，来源 frame 收到 `remote: false`；
- 返回的 id 用于移除监听。

### 6.3 资源

```javascript
GM_getResourceText('name'); // 文本（任意 MIME 均按 UTF-8 解码）
GM_getResourceURL('name'); // data:<mime>;base64,... URL
```

资源在脚本运行时由扩展抓取（携带 Cookie），单个上限 10 MB。未声明的资源名返回 `null`。

### 6.4 `GM_xmlhttpRequest`

```javascript
const handle = GM_xmlhttpRequest({
  method: 'POST',
  url: 'https://api.example.com/items',
  headers: { 'Content-Type': 'application/json' },
  data: JSON.stringify({ ok: true }),
  responseType: 'json', // 'text' | 'json' | 'arraybuffer' | 'blob' | 'document'
  timeout: 15000,
  anonymous: false, // true → 不携带 Cookie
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
    /* 响应体下载进度 */
  },
  onload(res) {},
  onerror(e) {},
  ontimeout() {},
  onabort() {},
  context: anyContext,
});

handle.abort(); // 触发 onabort
```

**请求体**支持 `string`、`URLSearchParams`、`FormData`、`ArrayBuffer`、TypedArray、`Blob`。

**响应对象**字段：

| 字段                    | 说明                                                        |
| ----------------------- | ----------------------------------------------------------- |
| `status` / `statusText` | HTTP 状态                                                   |
| `finalUrl`              | 跟随重定向后的 URL                                          |
| `responseHeaders`       | 原始响应头字符串（`CRLF` 分隔）                             |
| `responseText`          | 原始文本                                                    |
| `response`              | 按 `responseType` 解析后的值                                |
| `responseXML`           | XML/HTML MIME 或 `responseType: 'document'` 时的 `Document` |
| `mime` / `size`         | MIME 与字节数                                               |
| `readyState`            | 固定为 `4`（onload 时）                                     |
| `context`               | 原样回传                                                    |

说明：

- 仅支持 `http:` / `https:` URL；同源请求无需 `@connect`；跨域请求必须声明 `@connect` 中的主机名；
- 默认携带 Cookie（`credentials: 'include'`）；`anonymous: true` 时不携带 Cookie；
- 默认超时 60 秒（可用 `timeout` 覆盖）；`nocache: true` 使用 `cache: 'no-store'`；`redirect` 支持 `follow` / `manual` / `error`；
- `binary: true` 等价于 `responseType: 'arraybuffer'`；
- 上传进度依赖浏览器支持流式请求体；不支持时会自动重试为普通请求，并在上传完成后补发一次 100% 进度与 `upload.onload`；
- 响应上限：文本类 5 MB、二进制类（`arraybuffer` / `blob` / `binary`）20 MB，超过会中止并抛出错误。

### 6.5 `GM_download`

```javascript
const handle = GM_download({
  url: 'https://example.com/file.zip',
  name: '/scripts/file.zip', // 相对 Downloads 目录的路径
  saveAs: false, // true → 弹出另存为（受浏览器设置影响）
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

- 支持 `http/https/data:` URL；页面 `blob:` URL 会先转为 data URL（上限 48 MB）；
- `name` 会做文件名清理，限制在 Downloads 目录内；
- 自定义请求头在 Chrome 拒绝时会自动重试一次（不带请求头）；
- 不受 `@connect` 限制（`@connect` 只约束 `GM_xmlhttpRequest` 与 `GM_cookie`）；
- 需要 `@grant GM_download`。

### 6.6 Cookie

```javascript
GM_cookie.list({ url: 'https://example.com/' }).then((cookies) => {});
GM_cookie.list({ domain: 'example.com', name: 'sid' }, (cookies, error) => {});

GM_cookie.set({ url: 'https://example.com/', name: 'theme', value: 'dark' });
GM_cookie.delete({ url: 'https://example.com/', name: 'theme' });
```

- 参数直接映射 `chrome.cookies` 的查询/设置字段（`url`、`name`、`domain`、`path`、`secure`、`httpOnly`、`sameSite`、`expirationDate`、`storeId` 等）；
- 支持回调 `(result, error)` 与 Promise 两种风格；
- **作用域限制**：只能访问当前页面同源主机（或其父域，如页面在 `a.example.com` 时 `domain: '.example.com'`）或 `@connect` 明确允许的主机；必须提供 `url` 或 `domain`，不支持无范围读取全部 Cookie；越权调用会报错 `GM_cookie 被同源/@connect 限制拒绝`；
- 扩展已内置 `cookies` 权限，无需额外授权。

### 6.7 标签页存储

```javascript
GM_saveTab({ scrollY: 120 }); // 保存当前标签页专属数据
GM_getTab().then((tab) => {}); // 读取当前标签页数据（默认 {}）
GM_getTabs().then((all) => {}); // { [tabId]: value }，包含所有有数据的标签页
```

标签页关闭后其数据自动清理，适合记录每个标签页的进度、草稿等。

### 6.8 桌面通知

```javascript
const notification = GM_notification({
  title: '任务完成',
  text: '已下载 3 个文件',
  image: 'https://example.com/icon.png', // 也支持 iconUrl
  progress: 100, // 0-100，使用 progress 型通知
  silent: true,
  timeout: 5000, // 毫秒；到点自动关闭并触发 ontimeout
  onclick() {},
  ondone(byUser) {},
  ontimeout() {},
});

notification.close();
```

- 使用系统通知（`chrome.notifications`）；创建失败时回退为页内提示；
- 支持字段：`title`、`text` / `message`、`image` / `iconUrl`、`progress`、`silent`、`timeout`，以及 `onclick`（点击通知时调用，无参数）、`ondone(byUser)`、`ontimeout()`、`close()`；
- **已知限制**：`buttons` 目前不会透传（传入会被忽略，按钮点击回调不会触发）；Firefox 专有字段如 `highlight` 也会被忽略；
- `ondone(byUser)` 在通知关闭时调用；`ontimeout` 在超时关闭时优先调用。

### 6.9 新标签页

```javascript
const tab = GM_openInTab('https://example.com/', {
  active: false,
  insert: true, // 紧邻当前标签页插入
  incognito: false, // true → 尝试无痕窗口，失败回退普通标签
  setParent: false, // 仅 Firefox 有效，此处接受但忽略
});

tab.id; // 创建成功后异步填入的标签页 id
tab.closed; // 是否已关闭
tab.onclose = () => {};
tab.close(); // 关闭该标签页
```

- 仅支持 `http/https`；
- 标签页被外部关闭时触发 `onclose`。

### 6.10 网络规则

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

- `selector` 支持 `@match` 风格、glob 或 `/regex/`，内部转换为 Chrome declarativeNetRequest 的 `regexFilter`，因此需为 RE2 兼容正则（不支持 lookbehind 等）；
- `action`：`cancel`（阻断）、`skip`（放行/白名单，优先级高于阻断）、`redirect`（跳转）、`modify`（设置请求头）；
- 规则数量上限 32 条，作用域为发起脚本的标签页；规则与标签页绑定并在 Service Worker 重启后保持，页面关闭或调用 `remove()` 时清理。

### 6.11 剪贴板

```javascript
GM_setClipboard('纯文本');
GM_setClipboard('<b>富文本</b>', 'html');
GM_setClipboard('文本', { type: 'text', mimetype: 'text/plain' });
```

HTML 模式通过 `ClipboardItem` 写入 `text/html` + `text/plain`；浏览器不支持时退化为纯文本。

### 6.12 菜单命令

```javascript
const id = GM_registerMenuCommand('打开设置', () => openSettings(), 's');
GM_unregisterMenuCommand(id);
```

- 命令注册到侧边栏「用户脚本」区域，点击即执行；
- 第三个参数为访问键提示（仅展示）；
- 脚本更新或删除时其菜单自动清理。

### 6.13 `GM_info`

```javascript
GM_info = {
  scriptHandler: 'Tampermonkey',
  scriptHandlerVersion: '<扩展版本>',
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

`scriptHandler` 固定报告 `Tampermonkey`，以兼容依赖管理器身份的脚本。`scriptMetaStr` 为对应的元数据块文本。

### 6.14 其他全局

| API                                     | 说明                                   |
| --------------------------------------- | -------------------------------------- |
| `GM_addStyle(css)`                      | 插入 `<style>`，返回元素               |
| `GM_addElement(tag, attrs?, children?)` | 创建并挂载元素；`attrs.style` 可传对象 |
| `GM_log(...args)`                       | 输出到控制台，前缀 `[GM]`              |
| `unsafeWindow`                          | 等于 `window`                          |
| `window.onurlchange`                    | 见 [6.15](#615-windowonurlchange)      |

### 6.15 `window.onurlchange`

```javascript
window.onurlchange = (event) => {
  console.log(event.url, event.oldUrl);
};
```

在 `pushState` / `replaceState` / `popstate` / `hashchange` 后触发，事件对象为 `{ type: 'urlchange', url, oldUrl }`，适用于单页应用（SPA）。建议在元数据中声明 `@grant window.onurlchange`（仅作声明用途）。

说明：`onurlchange` 是页面级属性，同一页面中多个脚本会互相覆盖，应只在一个脚本中使用。

### 6.16 `GM` 命名空间（Promise）

`GM.*` 与旧接口一一对应，返回 Promise：

| 命名空间方法                                                                    | 等价接口                                   |
| ------------------------------------------------------------------------------- | ------------------------------------------ |
| `GM.getValue` / `GM.setValue` / `GM.deleteValue` / `GM.listValues`              | `GM_getValue` 等                           |
| `GM.getValues` / `GM.setValues` / `GM.deleteValues`                             | 批量存储                                   |
| `GM.getResourceText` / `GM.getResourceUrl`                                      | `GM_getResourceText` / `GM_getResourceURL` |
| `GM.xmlHttpRequest(details)`                                                    | 成功 resolve 响应，失败 reject             |
| `GM.download(details)`                                                          | 成功 resolve 下载信息                      |
| `GM.notification(details)` / `GM.openInTab(url, options)`                       | 对应同步接口                               |
| `GM.cookie.list/set/delete`                                                     | 对应 `GM_cookie`                           |
| `GM.getTab/saveTab/getTabs`                                                     | 标签页存储                                 |
| `GM.addValueChangeListener/removeValueChangeListener`                           | 值监听                                     |
| `GM.addStyle/addElement/setClipboard/registerMenuCommand/unregisterMenuCommand` | 对应接口                                   |
| `GM.info` / `GM.log`                                                            | `GM_info` / `GM_log`                       |

```javascript
const data = await GM.xmlHttpRequest({ url: 'https://api.example.com/me', responseType: 'json' });
const theme = await GM.getValue('theme', 'light');
```

---

## 7. 依赖与资源

### 7.1 `@require`

```text
// @require https://cdn.example.com/lib.js
// @require https://cdn.example.com/plugin.js
```

- 由扩展抓取（携带 Cookie），按声明顺序在用户脚本之前执行，可直接向页面 `window` 暴露全局；
- 单个依赖上限 10 MB；成功结果缓存 7 天，刷新失败时回退旧缓存；
- 抓取失败时记录警告并跳过该依赖，不影响主脚本执行。

### 7.2 `@resource`

```text
// @resource icon https://example.com/icon.png
// @resource config https://example.com/config.json
```

```javascript
const iconUrl = GM_getResourceURL('icon'); // data:image/png;base64,...
const config = JSON.parse(GM_getResourceText('config'));
```

资源同样缓存 7 天；`GM_getResourceURL` 返回 data URL，可直接用于 `<img src>` 或 `fetch`。

---

## 8. 调试

- 脚本在页面控制台输出前缀为 `[GM]` 的日志；
- 侧边栏「用户脚本」顶部会显示执行后端：`userScripts`（原生）或 `debugger`（兼容模式，浏览器顶部会出现调试提示）；调试器回退后端在部分 Chrome 版本对子 frame（如跨进程 iframe）存在已知限制：自动运行只由**顶层 frame 导航**触发，后续子 frame 单独导航不会重新触发（原生 `chrome.userScripts` 后端支持子 frame 导航）；需要多 frame 时优先使用原生 `chrome.userScripts`；
- 手动运行会立即执行并给出成功/失败提示（静默模式仅关闭成功提示）；
- 导入时若有元数据问题，会在导入结果中列出警告（例如未实现的 `@grant`、无法识别的匹配规则）；
- 抓取 `@require` / `@resource` 失败会输出 `[UserScripts] @require failed: …`；
- GM 桥接超时通常意味着当前页面没有注入桥接脚本：确认脚本已启用且当前 URL 命中匹配规则。

常见错误：

| 现象                                  | 原因                                                               |
| ------------------------------------- | ------------------------------------------------------------------ |
| `GM bridge timeout`                   | 脚本被执行，但页面缺少桥接内容脚本（多为匹配模式问题或扩展刚重载） |
| `GM_xmlhttpRequest 被 @connect 拒绝`  | 跨域请求未声明 `@connect`                                          |
| `GM_download 需要 @grant GM_download` | 未声明对应 `@grant`                                                |
| `GM_webRequest` 规则无效              | `selector` 无法转换为合法正则                                      |
| 脚本在 iframe 中重复执行              | 未声明 `@noframes`（这是默认行为）                                 |

---

## 9. Tampermonkey 兼容性与差异

本节汇总当前实现对 Tampermonkey、Greasemonkey 与 Violentmonkey 风格 `.user.js` 脚本的兼容范围、导入步骤与差异。实现位置：`packages/shared/src/userscript-file.ts`（元数据解析/序列化）、`packages/shared/src/userscripts.ts`（GM 兼容层与匹配）、`app/chrome-extension/entrypoints/background/userscripts/index.ts`（后台执行与授权）与 `app/chrome-extension/entrypoints/install/App.vue`（安装确认页）。

### 9.1 支持范围

**当前实现支持导入、启用并运行 Tampermonkey 格式的 `.user.js`，也支持导出同格式脚本。**

- **导入方式**：侧边栏「用户脚本」→「导入」，选择本地 `.user.js`（单文件 ≤ 2 MB、一次 ≤ 20 个）或粘贴源码；访问/下载 `.user.js` 链接打开内置安装确认页；`chrome_user_scripts` 工具的 `action: "import"`（`text` / `files`）与 `action: "export"` 走同一实现。侧边栏与安装页在写入前展示解析结果与警告并需确认，MCP 导入则直接返回 `imported` 与 `warnings`。导入脚本默认**停用**，需在列表中启用。相同「名称 + namespace」的已导入脚本再次导入会原地更新（保留 id、启用状态、顺序与 GM 存储）。没有 `// ==UserScript==` 元数据块时整段文本作为代码导入并标记「仅手动」；无 `@match` / `@include` 的脚本同样按「仅手动」处理。
- **元数据字段**：`@name`（含 `@name:xx` 本地化）、`@namespace`、`@version`、`@description`（含 `@description:xx`）、`@author`、`@homepageURL` / `@homepage`、`@icon` / `@iconURL` / `@defaulticon`（仅 `http(s)` / `data:` URL）、`@match`（支持 `<all_urls>`；含通配符主机或端口的模式在运行时按等效正则匹配）、`@include`（glob 或 `/regex/`）、`@exclude`、`@exclude-match`、`@run-at`（`document-start` / `document-end` / `document-idle`；`document-body` 及其他值归入 `document-idle`）、`@grant`（旧式 `GM_xxx` 与新式 `GM.xxx`）、`@connect`、`@require`、`@resource`、`@noframes`，以及私有键 `@chrome-mcp-plus-order`、`@chrome-mcp-plus-manual`。`@updateURL` / `@downloadURL` 仅导入告警、不生效；未知键忽略。
- **GM API（`@grant` 可声明，含 Promise 化的 `GM.*` 命名空间）**：`GM_getValue`、`GM_setValue`、`GM_deleteValue`、`GM_listValues`、`GM_getValues`、`GM_setValues`、`GM_deleteValues`、`GM_addValueChangeListener`、`GM_removeValueChangeListener`、`GM_getResourceText`、`GM_getResourceURL`、`GM_cookie`、`GM_getTab`、`GM_saveTab`、`GM_getTabs`、`GM_webRequest`、`GM_download`、`GM_addStyle`、`GM_addElement`、`GM_xmlhttpRequest`、`GM_openInTab`、`GM_notification`、`GM_setClipboard`、`GM_registerMenuCommand`、`GM_unregisterMenuCommand`、`GM_info`、`GM_log`、`unsafeWindow`，以及 `window.onurlchange`（按 Tampermonkey 约定声明，无需实现）。`GM_info.scriptHandler` 固定报告 `Tampermonkey`，`scriptWillUpdate` 为 `false`。
- **`@grant none`**：不注入 GM 兼容层，脚本仍以 MAIN world 运行，但上述 `GM_*` / `GM.*` / `GM_info` / `unsafeWindow` 均不可用。
- **运行模型**：脚本在页面 **MAIN world** 执行；未声明 `@noframes` 时默认在所有 frame 运行（自动与手动一致）；启用后按 `@match` / `@include` 自动匹配，手动运行跳过 URL 匹配；`GM_registerMenuCommand` 注册的命令显示在侧边栏脚本行。
- **依赖与资源**：`@require` 按声明顺序在用户代码前执行；`@require` / `@resource` 由扩展携带 Cookie 抓取，单个上限 10 MB、缓存 7 天（刷新失败回退旧缓存），抓取失败时记录警告并跳过，不阻塞主脚本；`@resource` 通过 `GM_getResourceURL` 以 data URL 暴露。
- **GM 桥接**：GM 函数只存在于用户脚本包装函数的闭包中，不挂到 `window`；桥接校验脚本鉴权、来源与 `@grant`，通道使用每次执行独立的 MessagePort 加密与认证。

### 9.2 最小导入与使用步骤

1. 打开侧边栏 →「用户脚本」，点击「导入 .user.js」，选择 Tampermonkey 的 `.user.js` 文件（或粘贴源码）。
2. 在「导入预览」中核对名称、匹配规则、`@grant` / `@connect`、依赖与警告，点击「确认导入」；脚本默认停用。
3. 在列表中打开该脚本的启用开关；之后在匹配页面自动运行（若显示兼容模式，见 9.3 的调试器限制）。
4. 需要立即在当前标签页试跑时点击「运行」（跳过 URL 匹配；停用脚本需先启用）；已注册的 `GM_registerMenuCommand` 命令显示在脚本行下方。
5. 需要迁移回 Tampermonkey 时点击「导出」，得到的 `.user.js` 可直接拖入 Tampermonkey / Violentmonkey。

### 9.3 不支持或行为不同

| 项目                     | 行为 / 差异                                                                                                                                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 自动更新                 | `@updateURL` / `@downloadURL` 仅导入告警，不检查更新、不自动更新；更新需重新导入（同名 + 同 namespace 原地更新）。                                                                                                                           |
| 云同步                   | 无脚本、GM 存储或设置的云同步；GM 存储保存在 `chrome.storage.local`，不加密，受扩展存储配额约束。                                                                                                                                            |
| 后台脚本 / `@background` | 不支持；脚本只在匹配页面（及其 frame）中运行。                                                                                                                                                                                               |
| `GM_notification` 按钮   | `buttons` 当前未透传，按钮不显示、按钮点击回调不会触发；支持 `title` / `text` / `image` / `iconUrl` / `progress` / `silent` / `timeout` / `onclick` / `ondone` / `ontimeout` / `close()`；`highlight` 忽略；系统通知创建失败时回退页内提示。 |
| `GM_cookie` 范围         | 仅当前页同源主机（或其父域，如页面在 `a.example.com` 时可用 `domain: '.example.com'`）或 `@connect` 允许的主机；必须提供 `url` 或 `domain`，不支持无范围读取全部 Cookie。                                                                    |
| `GM_xmlhttpRequest`      | 仅支持 `http(s)`；跨域必须声明 `@connect`；默认携带 Cookie（`anonymous: true` 不携带）；默认超时 60 秒；文本响应 5 MB / 二进制响应 20 MB 上限。                                                                                              |
| `GM_download`            | 仅支持 `http(s)` / `data:` 与页面 `blob:`（≤ 48 MB）；不受 `@connect` 限制；自定义请求头被 Chrome 拒绝时自动重试一次（不带请求头）。                                                                                                         |
| `GM_webRequest`          | 每次注册最多 32 条规则；`selector` 需能转换为 RE2 兼容正则（不支持 lookbehind 等）；规则绑定发起标签页并随 Service Worker 重启保留；回调只报告该标签页内的命中请求；`skip` 优先于其他动作。                                                  |
| `GM_openInTab`           | 仅支持 `http(s)`；`setParent` 接受但忽略（Firefox 专有）；`incognito` 尽力创建无痕窗口，失败回退普通标签。                                                                                                                                   |
| 安装页抓取               | 不携带 Cookie（`credentials: 'omit'`）；需要登录的 `.user.js` 链接应先在普通标签页下载到本地，再通过侧边栏导入。                                                                                                                             |
| 多 frame 与手动运行      | 自动与手动运行都遵循 `@noframes` / `allFrames`；停用脚本不能运行（含 MCP `action: "run"`）；调试器回退后端的自动运行只由顶层 frame 导航触发，后续子 frame 单独导航不会重新触发，DevTools 占用调试器时自动触发可能失败。                      |
| 沙箱                     | 无隔离沙箱：脚本以页面 MAIN world 权限运行；`@connect` 只约束扩展代发的 `GM_xmlhttpRequest` / `GM_cookie`，不限制页面 `fetch` / `XMLHttpRequest` 或 DOM 访问。                                                                               |
| `window.onurlchange`     | 页面级单例属性，多个脚本会互相覆盖；由 `pushState` / `replaceState` / `popstate` / `hashchange` 触发。                                                                                                                                       |
| 上传进度                 | 浏览器拒绝流式请求体时退化为请求完成后补发一次 100% 进度。                                                                                                                                                                                   |
| `@run-at`                | `document-body` 及其他非标准值归入 `document-idle`。                                                                                                                                                                                         |
| `GM_info`                | `scriptHandler` 固定为 `Tampermonkey`、`scriptWillUpdate: false`，不反映真实管理器更新能力。                                                                                                                                                 |

---

## 10. 完整示例

### 10.1 配置面板、菜单命令与持久化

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

GM_registerMenuCommand('切换阅读模式', () => {
  GM_setValue('reader', !GM_getValue('reader', true));
  apply();
});

apply();
```

### 10.2 SPA 路由监听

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

### 10.3 依赖库与资源图标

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

### 10.4 批量下载

```javascript
// ==UserScript==
// @name         Example: batch download
// @namespace    https://example.com/userscripts
// @version      1.0.0
// @match        https://example.com/gallery/*
// @grant        GM_download
// @grant        GM_registerMenuCommand
// ==/UserScript==

GM_registerMenuCommand('下载本页图片', async () => {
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

### 10.5 请求拦截与改写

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

## 11. 发布要求（维护者）

每次发布新版本时，Release workflow 会将中文手册（`docs/USERSCRIPT_GUIDE_zh.md`）作为 `插件编写手册.md` 打入唯一发布的整合压缩包 `chromabridge-vX.Y.Z.zip`。

- 发布流程复制 `docs/USERSCRIPT_GUIDE_zh.md` 生成 `插件编写手册.md`，无需再维护 `releases/` 副本；
- 若 GM 能力有增删，应同步更新 `docs/USERSCRIPT_GUIDE.md` 与 `docs/USERSCRIPT_GUIDE_zh.md`，再打 tag 发布；
- Release 只发布整合压缩包，内含扩展包、转发器、`使用说明.md`、本手册、`RELEASE_NOTES.md`、`mcp-config.example.json`、许可文本与 `SHA256SUMS.txt`。
