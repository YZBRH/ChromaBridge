# ChromaBridge Agent 指南

当 AI Agent 需要通过 `ChromaBridge` MCP 服务驱动真实 Chrome 浏览器时，使用本指南：
路由、安全默认值、常见流程与恢复方式。

## 何时使用

当任务需要普通工具无法触及的实时浏览器时，使用 ChromaBridge：已登录会话、
JavaScript 渲染页面、点击与输入、响应式截图、网络/HAR 捕获、存储检查、无障碍审计或
多标签页操作。静态文本优先使用 HTTP 抓取。

## 前置条件

调用工具前，扩展与转发器必须已运行并完成配对：

- **Chrome/Chromium 116+**，以及通过 `chrome://extensions` → 加载已解压的扩展程序
  加载的解压扩展目录（包含 `manifest.json` 的文件夹）。
- **Node.js 22+**，用于单文件转发器（源码构建同样需要）。
- 扩展必须与转发器的配对码和端口匹配（默认 `127.0.0.1:12307`）。发布版扩展 ID 为
  `cdkefhjjhbjddbbgginjcefgiamkkghp`。
- 默认托管后台浏览器需要**同时**提供 Chromium/Chrome 可执行文件
  （`CHROME_MCP_BROWSER_PATH` / `--browser-path`）和该解压扩展目录
  （`CHROME_MCP_EXTENSION_PATH` / `--extension-path`）。品牌版 Chrome/Edge 可能忽略
  `--load-extension`；后台实例请使用 Chromium 或 Chrome for Testing。
- 在 WSL2 上使用 Windows Chrome 时，请启用镜像网络或在 Windows 上运行转发器；如果
  不需要 Linux 后台浏览器，请使用 `instanceId:"user"`（或 `--no-background`）。

## 首次调用

1. 调用 `chrome_list_instances`（无参数）查看已连接的浏览器与标签页数量。
2. 调用 `chrome_background_browser {action:"status"}`；若已停止，使用 `"start"`
   （private 模式为默认值，不包含登录态）。如需同时运行多个隔离浏览器，使用
   `{action:"start", count:N}`，并使用其返回的 UUID 分别路由。
3. 打开/选择标签页（`chrome_navigate`、`get_windows_and_tabs`），交互前先用
   `chrome_read_page` 读取它。

托管浏览器是安全默认值；仅在需要时附加到用户的浏览器。

## 实例与路由

每个浏览器工具接受可选的 `instanceId`：

- 省略或传入 `background`：默认托管后台浏览器。
- 传入 `user`：最新的用户自有浏览器。请将其视为敏感目标。
- 传入来自 `chrome_list_instances` 的 UUID：指定某个精确实例。

启用后台浏览时（默认），省略 `instanceId` 属于**失败即报错（fail-closed）**：如果托管
后台浏览器无法启动或连接（例如缺少 `CHROME_MCP_EXTENSION_PATH`、品牌版 Chrome 忽略了
`--load-extension`，或 Linux root 未设置 `CHROME_MCP_BACKGROUND_NO_SANDBOX=1`），调用
会失败并返回可操作提示。它**不会**静默回退到用户的浏览器。要使用已配对的用户浏览器，
请显式传入 `instanceId:"user"`，或用 `--no-background`（`CHROME_MCP_BACKGROUND=0`）
启动转发器；只有在后台浏览被显式禁用时，省略 `instanceId` 才会路由到已连接的用户/活动
浏览器。对象响应包含 `effectiveInstanceId` 和 `fellBack`，调用方可据此确认实际执行的
浏览器。

### 托管后台实例

`chrome_background_browser {action:"start", count:1-8}` 启动使用独立 profile 的独立
进程。每个实例获得稳定的 `instanceId`；同时运行多个实例时，请传入该 UUID（而不是
`background`）。实例默认是临时的：手动停止、空闲超时、崩溃或转发器退出时，其 profile
目录会被删除。

- `retainProfile:true` 将 profile 保留在
  `~/.config/chrome-mcp-plus/profiles/instance-<id8>`。
- `profile:"name"` 创建命名的持久 profile（`count>1` 时为 `name-1..name-N`），始终保留。
- `mode:"regular"` 仅使窗口可见；持久化仍需要 `profile` 或 `retainProfile:true`。
- `{action:"stop", id:"<uuid>"}` 停止单个实例；`{action:"stop", all:true}` 停止全部。
- `chrome_batch` 可以并行作用于多个返回的 UUID。

`tabId` 默认指向活动标签页，但静默操作期间「活动」存在歧义。只要会发起一次以上调用，
就应显式传入 `tabId`。省略 `tabId` 时由 `windowId` 选择标签页。`frameId` 为支持它的
工具指定 iframe（`chrome_click_element`、`chrome_computer`、`chrome_fill_form`、
`chrome_fill_or_select`、`chrome_hover`、`chrome_javascript`、`chrome_keyboard`、
`chrome_page_audit`、`chrome_read_page`、`chrome_storage`、`chrome_upload_file`）。

## 工具分档

转发器暴露三种分档之一（`--tool-profile` 或 `CHROME_MCP_TOOL_PROFILE`）：

- `minimal`（9 个工具）：标签页/实例、navigate、read_page、click、fill、screenshot、
  wait_for、javascript。适用于有限的上下文预算。
- `core`：minimal 加 background_browser、switch/close tabs、get_web_content、
  fill_form、keyboard、hover、scroll、computer、console、cookies、print_pdf、dialogs、
  file_upload、page_audit。
- `full`：全部工具，包括动态 `flow.*` 录制/回放工具。

如果工具缺失，请先检查分档，再判断服务器是否故障；切勿递归调用 `chrome_batch`。

### tools/list 延迟

`tools/list` 在启动时预取，并缓存 10 s（single-flight），因此重复调用约 2 ms。当 stdio
转发器进程拥有本地 hub（`--stdio`）时，首次调用在进程内构建（约 3 ms），无需支付约
55 ms 的 HTTP 往返；复用或外部 hub 仍使用 HTTP。`callTool` 从不缓存。

full 分档的动态 `flow.*` 工具探测上限为 1.2 s（`FLOW_TOOLS_LIST_TIMEOUT_MS`），失败时
回退到上一次成功的 5 s 缓存，因此已配对但无响应的扩展不会让首次 full 分档
`tools/list` 阻塞约 5 s（最坏约 1.2 s；无扩展时约 13 ms）。缓存只会由成功的 `items`
数组刷新，探测失败会保留之前的值。

超时或失败后，`listDynamicFlowTools` 进入负向冷却
（`FLOW_TOOLS_FAILURE_COOLDOWN_MS = 10000`）：在 10 s 内立即返回过期缓存而不再探测，
因此重复的 `tools/list` 调用不会每次都承担 1.2 s 的列出预算。成功（包括空数组
`items: []`）会清除冷却；正向 TTL 仍为 5 s。扩展无响应时，首次探测约 1.2 s，冷却期内
的后续调用约 10 ms。

## 静默操作与接管

没有全局焦点或「接管」设置：除非单次调用显式选择启用，扩展保持静默。浏览器调用默认
不会抢占焦点或激活标签页。当用户必须看到页面（登录、同意、手动步骤）时，在该次调用中
传入 `takeover:true`。传入 `background:true` 可显式禁止焦点，即使工具具有其他激活行为。
`chrome_switch_tab` 要求 `takeover:true`，因为切换活动标签页属于焦点变更。静默调用找不到
目标时，请传入显式 `tabId`，而不是切换浏览器。

## 读取页面

`chrome_read_page` 返回无障碍树和稳定的 `ref` 值：

- `filter:"interactive"` 仅列出控件。
- `maxLines` / `offset` / `full` 用于分页读取大型树；`depth` 限制深度。
- `refId` 将后续读取限定到最近的子树。

随后使用返回的 `ref` 调用 `chrome_computer`：`left_click`、`type`、`key`、`hover`、
`scroll`、`left_click_drag`、`wait`、`resize_page` 或 `screenshot`。点击时保持光标尖端
居中；优先使用 `ref` 而非坐标。简单单元素操作使用 `chrome_click_element` /
`chrome_fill_or_select`，手势、坐标和组合键使用 `chrome_computer`。

`chrome_click_element` 也可按无障碍名称查找并点击：
`{label:"Follow", role:"button", nth:0}`。当 Polymer/lit 页面在视觉上选中了控件但未使
表单变脏时，使用 `strategy:"native"`（`element.click()`）；未知框架则使用
`"events+native"`。默认 `events` 保持现有 MouseEvent 行为；坐标点击忽略 strategy。

## 紧凑结果

结果为紧凑 JSON。大型文本块以 `{truncated:true,totalBytes,preview}` 形式返回。

- `full:true` 覆盖限制；`limit`/`offset`、`maxLines`、`maxChars`、`maxHtmlChars`、
  `maxIssues` 和 `maxNodes` 限定结构化输出。
- `selector`、`scope` 和 `filter` 在构建输出前缩小目标范围。
- `select:["items[].name"]` 仅保留这些路径；`omit:["items[].secret"]` 将其丢弃。路径
  使用点号和 `[]` 表示列表；未匹配的 `select` 路径会在 `[projection]` 块中连同附近可用
  字段名一起返回。
- `chrome_storage` 原样返回值；`includeValues` 展开存储值。
- 文本块受 `CHROME_MCP_MAX_RESULT_BYTES` 限制（默认 512 KiB）；内联图片 base64 载荷在
  单个结果中的总量受 `CHROME_MCP_MAX_IMAGE_TOTAL_BYTES` 限制（默认 4 MiB；可选的单图
  `CHROME_MCP_MAX_IMAGE_BYTES`；`CHROME_MCP_CAP_IMAGE_BLOCKS=0` 禁用图片上限）。超出
  预算的图片会变成仅含元数据的文本占位符，而不是截断的 base64。

## 填写表单

在单次调用中批量填写：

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

- 目标按 `ref` > `selector` > 无障碍 `label` > 表单 `name` 的顺序解析。`action` 为
  `fill|click|check|uncheck|select|upload`（upload 指向 `chrome_upload_file`）。
- `fillJson: {"Email": "a@b.c", "Remember": "click"}` 按 label 填写；`"Label#2"` 指向
  第二个重复 label。歧义子串 label 会失败并返回候选匹配。
- `probe:true` 报告控件种类与驱动，但不写入；`dryRun:true` 解析并规划批次，但不触碰页面。
- `advance` 在批次结束后点击下一个控件。单个原生字段请使用 `chrome_fill_or_select`。
- 填写后探测：重新读取页面（或字段子树），确认值和每个字段的成功/失败结果。
- 逐步推进：填写、探测，然后点击/提交或 `chrome_wait_for`。当验证是串行的，不要并行
  填写所有字段并提交。

## 审计与采集

`chrome_page_audit` 除 `action:"focus"` 外均为只读；`focus` 会聚焦元素并派发 focus/blur
处理器，因此只读策略会隐藏或拒绝该操作。其他操作只读取页面或会话快照：

- `action:"a11y"`（默认）：通过 `engine:"axe"` 运行完整 axe-core（WCAG 2.1 A/AA）；
  可添加 `includeContrast:true`、`scope`（CSS）和 `maxIssues`。`engine:"lite"` 使用内置
  检查器；axe 失败时回退到 lite。
- `action:"report"` 运行相同审计并返回有界的 QA 报告：`format:"json"` 给出按 impact
  统计的结构化总数以及每条规则违规项（`id`、`impact`、`help`、`helpUrl`、`nodeCount`，
  最多 3 个 `nodes`）；默认 `format:"markdown"` 输出 `# Accessibility QA report` 标题、
  总数，然后按 severity/id/help/docs 和受影响数量列出每条规则。它支持
  `engine`/`includeContrast`/`scope`/`maxIssues`/`frameId`，上限为 50 条规则、每条规则
  3 个节点、每个文本字段 200 字符。报告的 URL 和标题原样返回（包括 userinfo、query
  值和 fragment）；只有 Markdown 渲染会转义内联格式字符。使用 `engine:"lite"` 时，
  即使 `maxIssues` 限制了返回的 issues，`summary.total`/`byImpact` 仍统计所有发现；
  每条规则的 `nodeCount` 来自 `byRule`。
- `frameId` 审计单个 iframe；`action:"frames"` 列出每个 iframe 及其
  `sameOrigin`/`accessible`，避免把跨域控件误判为缺失。`action:"frames"` 还会将来自
  `chrome.webNavigation.getAllFrames` 的数值 Chrome frame id 合并到每个条目：
  `frameId`、`parentFrameId`，以及 frame 加载失败时的 `errorOccurred`。ID 按 DOM 树
  顺序映射：嵌套和重复 URL 的 frame 按祖先关系解析，被审计文档自身的 `baseURI` 用于
  打破平局，唯一的宽松 URL 匹配是最终回退。只匹配被审计 frame 的后代（被审计 id `0`
  是标签页根节点，接受所有完整 frame）；父链断裂或成环的 frame 会被忽略。跨域 frame
  也会获得 id，因为 iframe 元素 URL 仍然已知。仅对 webNavigation 可见的 frame（例如嵌套
  跨域/OOPIF 子树）会作为合成条目追加，包含 `known:false`、
  `discoveredVia:"webNavigation"`、`accessible:false` 及其原始 `src`/`url`。将返回的
  id 作为 `frameId` 传给 `action:"focus"` 或 `action:"a11y"`；接受 `frameId` 的容器
  包括 `chrome_read_page`、`chrome_javascript`、`chrome_fill_form`、`chrome_storage`
  和 `chrome_upload_file`（完整列表见生成的工具参考）。
- `action:"snapshot"` 保存有界的会话 DOM 快照（`name`；默认 2000 个节点，`maxNodes`
  接受 1-20000；每个标签页最多 3 个快照、最多 10 个标签页、总计 6 MiB、24 h TTL），
  `action:"diff"` 比较两个快照（`snapshotId`、`targetSnapshotId`）以采集变化。
- `action:"collect"` 从匹配节点提取字段：
  `{selector|role, nameContains, within, fields, limit}`；`fields` 列出
  `text|value|name|role|tag|selector|href|state|geometry|attr:<name>|style:<prop>`。
  表单值（包括密码字段）原样返回。
- `action:"focus"` 读取键盘焦点顺序：按组合 DOM 顺序列出可 Tab 候选，正 `tabindex`
  优先（升序），然后是自然/`tabindex=0` 顺序。禁用、`inert`/`hidden`/`aria-hidden` 和
  `tabindex<0` 元素会被排除。`maxNodes` 默认 200（最大 1000），并遵循
  `scope`/`frameId`。每个候选报告 `index`、`tag`、`role`、`name`、`selectorPath`、
  `tabIndex`、`indicator`（`true|false|"unknown"`）、`focusVisible` 以及采样的 `styles`；
  `summary` 给出 `total`、`tabbable`、`positiveTabIndex`、`missingIndicator` 和
  `hiddenFocusable`。indicator 是聚焦前后的计算样式差异，因此静态 `box-shadow` 或其他
  永久样式不算 indicator；在支持时，`focus({focusVisible:true})` 会强制 `:focus-visible`。
  仅当 `focusVisible` 为 true 且未出现样式差异时才报告 `indicator:false`；否则缺失差异
  保持 `"unknown"`。文档缺少焦点时，`documentHasFocus:false` 加上
  `document_not_focused` 警告表示 indicator 为 `"unknown"`。审计结束后焦点返回之前的
  活动元素，或清除到 `body`。该操作会派发 focus/blur 处理器，并非只读。

## 截图

页面、元素和整页图像捕获始终使用 `chrome_screenshot`；它在工具结果中返回 image block。
除非明确测试页面自身的下载流程，否则绝不要编写页面 JavaScript canvas/blob/data-URL
下载脚本，也不要点击页面「保存图片」控件来捕获截图。如果当前工具分档中
`chrome_screenshot` 不可用或被策略阻止，请如实报告，而不是回退到 JavaScript 下载。

`chrome_screenshot` 捕获视口、元素（`selector`）或整页（`fullPage:true`；selector 优先）。
当 `storeBase64` 为 true（默认）时默认 image block 为压缩 JPEG，为 false 时为 PNG。
`savePng:true` 为显式选择启用，会将编码后的 PNG 或 JPEG（`.png`/`.jpg`）保存到下载；
不启用则不写文件。`format:"jpeg"` + `quality:1-100` 调整返回图像，`format:"png"` 返回
无损 PNG（PNG 忽略 quality）。`chrome_computer` 的 `action:"screenshot"` 仅用于 computer
交互循环中的视觉检查，从不保存文件；录制/回放步骤也从不保存文件。单个预设使用
`device`，最多六张响应式截图使用 `devices`：`iphone-se`、`iphone-14`、
`iphone-15-pro-max`、`pixel-7`、`pixel-8`、`galaxy-s23`、`ipad-mini`、`ipad-air`、
`ipad-pro-12`、`surface-pro-7`、`desktop-1280`、`desktop-1440`、`desktop-1920`、
`macbook-air-13`。

`annotate:true` 返回仅视口的带标注 PNG（标注会强制 PNG），在主 frame 中最多 40 个可见
交互元素上绘制编号框。结果增加 `annotated` 标志和有界的 `annotations` 对象：
`{count, truncated, total, items[{n, tag, role?, name, selectorPath, rect}]}`，其中
`name` 上限 80 字符，`selectorPath` 上限 160 字符；两者都会剥离不可见/双向/零宽字符。
`name` 仅来自无障碍名称来源（`aria-label`、`aria-labelledby`、`title`/`alt`/`placeholder`，
然后可见文本），因此隐藏的后代文本无法伪造它。`selectorPath` 保留叶子元素（截断从根
开始），并通过 CSS 转义保留真实 id。标注从不修改页面 DOM。`fullPage` 会被忽略并给出
警告；将 `annotate` 与 `selector` 或 `devices` 组合会报错。`savePng:true` 写入
`<name>_annotated_<timestamp>.png`。如果 canvas API 不可用，则返回原始图像，并带有
`annotated:false` 和原因。

## 网络捕获

`chrome_network_capture`：

- 先 `action:"start"` 再 `"stop"`；`url` 默认为活动标签页。
- 默认后端是轻量 webRequest。`needResponseBody:true` 或任意 WebSocket frame 选项
  （`includeWebSockets:true`、`analyze_ws`、`fullFrames`、`ws_analysis_filter`、
  `ws_analysis_limit`、`maxFrameBytes`、`maxTotalFrameBytes`）会自动选择 Debugger API，
  并可能与已打开的 DevTools 冲突。使用这些选项停止 webRequest 捕获时，会返回
  `warnings` 条目，而不是静默忽略。
- `includeStatic:false`（默认）跳过图片/脚本/样式。
- `includeWebSockets:true`（默认，Debugger 后端）捕获 WS frame；`maxFrameBytes` 和
  `maxTotalFrameBytes` 限定其大小。
- `action:"export_har"` / `"import_har"` 交换 HAR 1.2；headers、cookies、query 值和
  body 均原样保留。
- Debugger 捕获还会检测 GraphQL 操作，在每个请求上保存紧凑的 `initiator` 栈
  （url/line/functionName），并在 `analyze_ws:true` 时向 stop 结果附加
  `websocketAnalysis` 分组（JSON 结构、归一化文本模式、JSON 字段路径）。

## JS 逆向 / 调试

- `chrome_debugger_breakpoint` 按标签页管理 CDP 断点：
  `type:"url"`（`url`/`urlRegex` + 从 0 开始的 `lineNumber`）、`type:"script"`
  （`scriptId` 或 `text` URL/源码匹配）、`type:"xhr"`（`url`，为空匹配全部）、
  `type:"dom"`（`nodeId` 或 CSS `selector`、`mutationType`）、`type:"event"`
  （`eventName`）、`type:"exception"`（`state`）、`type:"function"`（`expression`）。
  `action:"add"` 返回 `breakpointId`/`breakpointIds`；重复的 xhr/dom/event/function 规则
  直接返回已有 id，不再重发 CDP；`remove` 接受 `breakpointId`、`type`（清除该类别）或
  `all:true`（移除失败的条目仍会列出并可重试）；`list` 输出摘要。
- `chrome_debugger_control` 操作：`status`、`wait`（配合 `timeoutMs`，返回
  `reason`/`hitBreakpoints`/`topFrame`/`callFrames` 摘要；保存的快照上限为 50 个 frame，
  并带 `truncated`/`totalCallFrames`）、`pause`、`resume`、`step_over`、`step_into`、
  `step_out`、`stop`（清除断点、恢复运行、禁用 Debugger，并仅分离 hub 自身的附加）。
- `chrome_debugger_inspect` 仅在暂停时可用：`frames`（详细 frame，支持 `offset`/`limit`
  分页与 `truncated`）、`scopes`（调用 frame 的作用域链）、`scope_props`（按 `objectId`
  或 `scopeIndex` 分页返回属性）、`evaluate`（`Debugger.evaluateOnCallFrame`，支持
  `returnByValue`、`awaitPromise`（已兑现的 promise 返回其值；暂停期间微任务不运行，
  因此待决 promise 报告 `awaitPromisePending`）、`throwOnSideEffect`）。
- `chrome_debugger_script` 操作：`list`（过滤/分页已解析脚本）、`search`（对源码进行
  正则/字面搜索，返回从 0 开始的 line/column 与从 1 开始的 `line`/`column`，分页）、
  `get`（带字节上限/偏移的源码）。源码按需缓存在有界 LRU（32 MB / 2000 条）中；单个
  源码上限 16 MB。不安全搜索正则（超过 512 字符、嵌套量词或重叠量词选择分支）会被拒绝；
  搜索受总字节数、脚本数量与墙钟预算限制，并报告 `truncated`/`budgetExceeded`。该工具
  会附加 CDP 调试器，因此其 `readOnlyHint` 为 false。
- `chrome_debugger_save_script` 按 `scriptId` 或 `url` 保存到转发器上传目录（回退：浏览器
  下载），仅使用 basename，可选 `format:true` 轻量美化（保留控制括号后的正则字面量和
  shebang 行）。
- 当标签页在调试器中暂停时，依赖渲染器的工具（`chrome_javascript`、`chrome_console`、
  `chrome_read_page`、点击/填写/滚动/键盘/computer 等）会快速失败并返回
  「页面已暂停，请先 resume」；调试器工具仍可调用。暂停状态在通用 CDP 命令超时后仍保留，
  并在 5 分钟管理器 TTL 后自动恢复；空闲调试会话在 60 s 后自动禁用（清除断点）。
  service worker 重启会丢失断点/暂停状态。
- 限制：仅主 frame 脚本；不附加跨域 OOPIF/iframe 目标。`Debugger.enable` 会重放
  `scriptParsed` 元数据；源码仅在需要时获取。

## 存储

`chrome_storage` 针对单个标签页操作 `local`、`session` 或 `indexeddb`。

- 操作：`list`、`get`、`set`、`remove`、`clear`、`export`、`import`。
- 使用 `keys`/`key`/`value`/`entries`；IndexedDB 还需要 `database`/`store`。
- 值原样返回；破坏性清除需要 `confirm:true`。

## 批量

`chrome_batch` 对最多八个 `targets`（实例 ID 或 `background`/`user`/`active`）运行同一个
浏览器工具，`concurrency:1-4`。每个目标相互隔离：单个失败不会导致整批失败。使用
`continueOnError` 并检查每个结果。

## 安全与只读策略

服务端可能隐藏工具、将操作限制为只读，或拦截来源。该策略具有权威性；除此之外工具结果
原样返回（不做密钥脱敏）：

- 只读安全工具是纯读取类：`get_windows_and_tabs`、`chrome_list_instances`、
  `chrome_read_page`、`chrome_get_web_content`、`chrome_console`、
  `chrome_get_css_styles`、`chrome_wait_for`、`chrome_history`、`chrome_bookmark_search`
  和 `chrome_screenshot`（`savePng` 默认 `false`，因此不保存的捕获不会执行下载）。混合
  工具仅保留安全操作（例如 `chrome_page_audit` 除 `focus` 外，`chrome_storage` 的
  list/get/export，`chrome_cookies` 的 get，`chrome_http_rules` 的 list）。
  `chrome_print_pdf`、性能 trace 和 `chrome_network_capture` 等工具除非操作方通过
  `allowedTools` 添加，否则会被隐藏/拒绝；`chrome_background_browser` 仅允许
  `action:"status"`。调试器工具会附加 CDP，因此在只读模式下同样默认隐藏/拒绝；通过
  `allowedTools` 选择启用后，仅保留其安全操作（`breakpoint list`、`control status`、
  `inspect frames/scopes/scope_props`、`script list/search/get`）。
- 只读模式下 `chrome_screenshot` 的 `savePng:true` 会被拒绝：保存文件属于写操作。截图
  参数会被归一化，使 `savePng` 为 false；不保存的截图只返回 image block，不执行下载。
- 只读模式下 `chrome_page_audit action:"focus"` 会被隐藏或拒绝：它会派发 focus/blur
  处理器，因此属于写操作。
- 只读模式仍会执行 `confirm` 门控并限制写入；不会脱敏或遮蔽工具结果。
- 不要将配对码或 Cookie 发送给第三方；`chrome_network_request` 使用浏览器自身会话。

## 故障恢复

1. 阅读错误信息。区分策略拒绝、工具缺失、过期 `ref` 与标签页缺失。
2. 传入显式 `tabId`，并以更小的范围重试一次。
3. 对于过期 `ref`，再次调用 `chrome_read_page` 并使用新 ref。
4. 如果标签页已关闭，重新运行 `get_windows_and_tabs` 或 `chrome_list_instances`。
5. 如果浏览器已停止，使用 `chrome_background_browser` 启动它。
6. 如果工具被隐藏，检查当前工具分档。
7. 不要盲目切换到其他浏览器驱动（Playwright、Puppeteer、其他 MCP）。只有在重试后
   ChromaBridge 仍无法访问目标时才这样做，并说明原因。
