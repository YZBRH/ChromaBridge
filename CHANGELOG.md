# Changelog

## [1.0.2] - 2026-12-24

安全与稳定性增强版本：新增 CDP 调试器工具集（工具总数 57）、可选反检测（stealth）与可信点击、网络发起栈与 WebSocket 载荷分析；加强来源策略、并发清理、资源生命周期及多项录制回放与界面缺陷修复。扩展 ID、默认端口、配对方式、配置路径与旧版数据保持兼容；manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.2`。

### Added

- **CDP 调试器工具集（新增 5 个工具，工具总数 52 → 57，`minimal` 9 / `core` 27 / `full` 57）**：`chrome_debugger_breakpoint`（`url` / `script` / `xhr` / `dom` / `event` / `exception` / `function` 断点）、`chrome_debugger_control`（`status` / `wait` / 暂停恢复 / 单步与启用配置）、`chrome_debugger_inspect`（暂停帧 `frames`、作用域 `scopes` / `scope_props` 与 `evaluateOnCallFrame`）、`chrome_debugger_script`（脚本列表 / 正则搜索 / 读取）与 `chrome_debugger_save_script`。共享 `utils/cdp-session-manager.ts` 按标签页复用调试器会话、暂停期间阻止超时分离（5 分钟 TTL 自动恢复 + keepalive）、空闲自动关闭；页面暂停时渲染进程相关工具快速失败。跨域 OOPIF/iframe 断点与 service worker 重启不持久化。
- **反检测（stealth）与可信点击**：`chrome_background_browser` `action: "start"` 支持 `stealth: true`（或转发器 `--stealth` / `CHROME_MCP_STEALTH=1`）以及可选 `timezone` / `locale` / `userAgent`（对应 `--stealth-timezone` / `--stealth-locale` / `--stealth-user-agent` 与 `CHROME_MCP_STEALTH_*`；非法 IANA / BCP 47 / User-Agent 启动即报错，`--no-stealth` / `stealth:false` 可显式关闭）：去除 `HeadlessChrome` User-Agent、随机化桌面窗口并让 headless screen 与其一致、去掉 `--disable-gpu` 并加入 `--disable-blink-features=AutomationControlled`（默认关闭）。`chrome_click_element` 新增 `trusted: true`，通过 CDP `Input.dispatchMouseEvent` 派发 `isTrusted=true` 鼠标事件（仅顶层 frame；按窗口串行化，失败时恢复原活动标签页，debugger 附加后解析坐标）。
- **网络捕获增强**：捕获 `initiator` 调用栈，新增可选 WebSocket 载荷分析（`analyze_ws`、`ws_analysis_filter`、`ws_analysis_limit`；相关选项自动选择调试器后端）。
- **预加载脚本选项**：注入脚本支持 `world`（默认 `MAIN`，可选 `ISOLATED`）与 `runImmediately`。
- **本地诊断与发布校验**：`chromabridge-bridge doctor` 列出检测到的 Chrome / Chromium / Edge、版本与路径建议，对 env / known 候选检查可执行性并告警，并对合并挂载（`/bin` → `/usr/bin`）指向同一文件的候选去重；`scripts/sync-release.mjs` 的 `--check` 新增固定 12 个产物与 `SHA256SUMS.txt` 条目/格式/文件名集合校验、缺失 README 报错、严格版本号校验与新版本 README 插入顺序修正，并新增 `scripts/sync-release.test.mjs`（node:test，7 项）。

### Changed

- **测试与 E2E**：扩展 175 文件 / 1,791 passed + 1 skipped；转发器 18 套件 / 429 passed（+1 snapshot）；共享包 8 项、发布脚本 9 项与校验脚本 2 项测试通过；真实 Chrome E2E：browser-smoke 35/35、ui-scenarios 7/7、stealth 27/27；agent-guide 12/12，`check-manifest-version` 8/8。
- **结构清理**：删除不可达的旧版流程转换分支、未引用的 `recovery-kernel` / `v2-reader` 与零引用导出；抽取统一的 alarm、动作处理、locale、HTTP 头与拖拽位置辅助实现；共享构建脚本的源文件清单与发布参数校验收敛，补充共享包与发布校验测试并接入 CI。
- **稳定测试**：`scheduler-integration` 心跳租约测试改用轮询等待替代固定 50ms / 200ms sleep，避免覆盖率或高负载下偶发失败。
- **清理与文档**：移除 web-editor / web-editor-v2、record-replay、toolkit 与 browser tools 中未使用的 `_` 前缀死代码；包描述与文档工具数统一为 57，README / CHANGELOG / 使用说明测试与产物体积数字同步刷新；`.github/workflows/ci.yml` 与 `release.yml` 纳入 sync-release 测试。
- **用户脚本文档**：在 README / README_zh / `docs/USERSCRIPT_GUIDE.md` / `docs/INSTALL_zh.md` 明确说明用户脚本功能兼容篡改猴（Tampermonkey / 油猴）`.user.js` 的导入与运行，新增「Tampermonkey 兼容性与差异」章节并列出资质核验后的元数据、GM API 与限制；按实现修正 `GM_notification` 按钮未透传、`GM_cookie` 同源/`@connect` 限制、手动运行沿用 allFrames 等描述；`chrome_user_scripts` 工具描述补充 `.user.js` 导入/导出说明并重新生成 `docs/TOOLS*.md`。
- **同类方案对比**：README / README_zh 的对比章节更新为 6 个同类产品（Qiksy Bridge、chrome-devtools-mcp、mcp-chrome、stealth-browser-mcp、Yolo Chrome MCP、huashu-chrome）的产品概览与核心能力矩阵（覆盖真实登录态、多实例、调试逆向、网络/代理、用户脚本、无障碍/设备、录制/编辑器、安全策略与传输协议），并如实标注各项目强项、数据核查日期（2026-12）与霁桥自身的安装/新项目取舍。

### Fixed

- **来源策略与诊断**：修复 wildcard 主机允许覆盖将子域规则误当作 apex 规则、路径大小写及 query/fragment 与运行时匹配不一致、端口规则交集判断错误、无关阻断通配主机误伤，以及 `@require` 非 HTTP(S) 地址和 `@connect` 路径范围校验缺口；doctor 探针拒绝 HTTP 重定向并校验最终 URL，避免向占端口的本地进程泄露配对 token。
- **桥接与后台浏览器**：修复并发 `disposeAll()` 重复释放、待处理请求与错误帧跨 socket 路由、Node 22 原生 HTTPS 下载 `autoSelectFamily` 兼容、后台浏览器启动失败时的退出等待及 doctor 浏览器版本探针环境变量清理。
- **录制回放与扩展运行时**：修复 cron day-of-month / day-of-week 通配符语义、导航等待监听器注册失败残留、RPC 断线后无法重连、异步刷新/初始化卸载后更新状态与悬浮拖拽监听器泄漏、旧 Port 断连清空新连接、录制检查点及通知归属边界；代理解析支持仅密码凭据。
- **数据与工具**：修复 i18n 占位符重复/二次替换、输出序列化共享引用指数膨胀与 `__proto__` 键处理、图片工具 ImageBitmap 资源释放、流程拓扑排序悬空边崩溃，以及发布脚本缺参/非法值校验与过期文档名清理。

### Verification

- 扩展 **175 files / 1,791 passed / 1 skipped**；转发器 **18 suites / 429 passed**（+1 snapshot）；agent-guide 12/12；`check-manifest-version` 8/8；sync-release + release-checksums 9/9；`pnpm typecheck`、ESLint、Prettier、`compile` 与 `pnpm check:version` 通过。
- 发布产物：`releases/v1.0.2/` 提供扩展包 `chromabridge-extension-v1.0.2.zip`（**2,862,419 B**，97 个 zip 条目；解包 **10,528,816 B** / **80** 个文件）、单文件转发器 `chromabridge-bridge-v1.0.2.mjs`（**1,168,867 B**）、完整文档、许可文本与 `SHA256SUMS.txt`。运行要求：**Node.js 22+**，Chrome / Chromium **116+**。

## [1.0.1] - 2026-12-21

界面本地化与布局修复版本，集中修复中文 / English 实时切换（`uiLocale`）时的布局、混合语言文案与实时更新问题，并纳入透明背景「Prism Bridge · 棱镜霁桥」Logo（v4）与应用内弹窗 / 提示替换原生 `alert` / `confirm` / `prompt`；功能集合、扩展 ID、默认端口、配对方式与设置兼容性不变；manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.1`。

### Changed

- **新 Logo（v4，「Prism Bridge · 棱镜霁桥」）**：采用透明背景上的霓虹彩虹拱桥 + 带金色轮廓与光晕的暖色太阳 + 两端带白色内窗的浏览器窗口节点（左青 / 右紫）与点状桥面、端锚光球设计（无深色底板或不透明矩形，浅色 / 深色 / 棋盘格背景均干净），替换原「Prism Span · 棱镜虹桥」v3；提供 `app/chrome-extension/assets/logo/logo.png` 1024 master 与 16/32/48/96/128 px 扩展图标（由 `python3 scripts/generate-logo-icons.py` 生成），popup / 安装页 / welcome / README 与安装文档同步更新；移除旧的 `logo.svg` / `logo-mark.svg` / `logo-mono.svg`。

### Fixed

- **应用内弹窗与提示**：扩展页面与注入浮层不再调用浏览器原生 `alert` / `confirm` / `prompt`。新增共享应用内确认框、输入框与 toast 宿主（支持中文 / English、明暗主题、焦点陷阱、Esc 取消与焦点恢复）；工作流错误改用非阻塞通知；Web Editor 与无障碍助手的参数收集改用 Shadow DOM / 页面内自定义浮层；仅破坏性操作、会触发外部写操作或刷新页面的操作保留确认。
- **双语切换布局（全页面）**：修复 popup、builder、welcome、安装页、侧边栏、工具集、用户脚本、工作流与 response viewer 在中文 / English 实时切换时的布局与溢出问题；`LanguageToggle` 改为固定宽度，切换时不再挤压相邻控件。
- **popup / builder**：修复 popup 头部、记录行与工具磁贴的双语换行与对齐；修复 builder 顶栏、触发器面板与重命名标题的布局抖动，统一属性表单与字段选择器的混合语言文案。
- **注入浮层与注入脚本**：修复元素标注（Element Marker）浮层挂载位置并适配响应式尺寸；修复录制器控件溢出并让步骤文案随录制实时更新；代理提示支持窄宽度换行；修复元素选择器令牌 / 底栏布局与无障碍助手的本地化显示。
- **工具集**：修复标签页、网格、分段控件与行内元素的双语换行及下拉选择框宽度；新增工具集消息规则，本地化混合语言警告 / 徽标并支持语言切换后实时更新；为省略显示的名称补充 `title` 提示。
- **安装页 / 缓存提示**：安装页图标加载失败时回退默认图标；解析警告随语言实时更新；缓存提示与警告 / 状态消息在切换语言后实时重译，不再保留旧语言文案。
- **消息目录与辅助模块**：补齐扩展页面、共享组件、工具集、用户脚本、工作流与注入脚本的中英文消息条目，并新增共享本地化辅助模块（`localized-message.ts`、`parser-warnings.ts`、`workflow-errors.ts`）。

### Verification

- 扩展 **164 files / 1,752 passed / 1 skipped**；转发器 **18 suites / 409 passed**（+1 snapshot）；agent-guide 12/12；`check-manifest-version` 8/8；sync-release 7/7；`pnpm typecheck`、ESLint、Prettier 与 `pnpm check:version` 通过。
- 发布产物：`releases/v1.0.1/` 提供扩展包 `chromabridge-extension-v1.0.1.zip`（**2,861,650 B**，97 个 zip 条目；解包 **10,529,300 B** / **80** 个文件）、单文件转发器 `chromabridge-bridge-v1.0.1.mjs`（**1,164,365 B**）、完整文档、许可文本与 `SHA256SUMS.txt`。运行要求：**Node.js 22+**，Chrome / Chromium **116+**。

## [1.0.0] - 2026-12-21

霁桥（ChromaBridge）正式更名后的首个版本。扩展 ID `cdkefhjjhbjddbbgginjcefgiamkkghp`、默认端口 `12307`、`CHROME_MCP_*` 环境变量、`~/.config/chrome-mcp-plus/` 配置与 profile 路径及上游 `mcp-chrome` 归属声明保持不变；manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 `1.0.0`。

### Added

- **中文 / English 运行时界面本地化**：新增 `uiLocale`（`chrome.storage.local`，默认 `zh-CN`，可选 `en`）与 `LanguageToggle` 语言切换，覆盖 popup、侧边栏、工具集、工作流、builder、welcome、安装页与响应查看器；`common/i18n` 消息目录统一管理扩展页面、共享组件、工具集文案与注入脚本提示（元素标注、录制器、元素选择器、代理提示等），切换实时生效并持久化。
- **「Prism Span · 棱镜虹桥」Logo（v3）与图标**：白色单跨拱桥被两道径向切口分为三段棱镜，上方升起太阳，配青绿→紫罗兰渐变圆角方块（`#0D9C90` 锚点）、日出辉光与玻璃高光/内描边；提供渐变 `logo.svg`、`logo-mark.svg` 与 `currentColor` 单色 `logo-mono.svg`；Chrome 直接渲染 16/32/48/96/128 px PNG（680 / 1,831 / 3,402 / 9,574 / 14,866 B），重新生成预览与边缘检查图（`delivery/ui-redesign/logo/`、`scripts/generate-logo-icons.py`），popup/安装页头部加入小号品牌 Logo。
- **完整 MCP 能力**：52 个工具与 `minimal`（9）/ `core`（24）/ `full`（52，另最多 20 个已发布流程动态工具）工具分档；页面审计（`a11y` / `report` / `snapshot` / `diff` / `frames` / `collect` / `focus`，axe-core 4.14.1 + lite 回退）、14 个设备预设、`chrome_batch`（最多 8 实例）、最多 8 个隔离后台浏览器实例（默认临时 profile，可 `retainProfile` / 命名保留）、录放与工作流、Web 工具集（网络调试 / 发包工作台 / 技术栈 / 代理服务器与代理池 / WebRTC 隐私）。
- **独立单文件转发器**：`chromabridge-bridge.mjs`（约 1.14 MB，Node.js 22+，零依赖），`chromabridge-bridge` 主命令并保留 `chrome-mcp-plus-bridge` / `chrome-mcp-bridge` / `mcp-chrome-bridge` 兼容别名；`--stdio` 自动拉起 hub，MCP 配置与 CLI 示例使用 `chromabridge` 键。
- **用户脚本与 GM 兼容层**：有序脚本、URL 触发 / 手动运行、`.user.js` 导入导出与链接安装页、完整 GM API（存储与值监听、`@require` / `@resource`、`GM_xmlhttpRequest`、`GM_download`、`GM_cookie`、标签页存储、`GM_notification`、`GM_openInTab`、`GM_webRequest`、Promise 化 `GM.*`）；MessagePort encrypt-then-MAC 通道。
- **发布与文档**：`agent:init` 安装 `.claude/chromabridge.md` 与 `<!-- chromabridge:begin -->` / `<!-- chromabridge:end -->` 标记块；`releases/v1.0.0/` 提供扩展包、单文件转发器、完整文档、许可文本与 `SHA256SUMS.txt`。

### Changed

- **产品显示名**：英文文档与界面使用 `ChromaBridge`，中文文档使用 `霁桥`（文档标题统一为 `霁桥 ChromaBridge` / `ChromaBridge`）。
- **仓库与包标识**：仓库 `chromabridge-monorepo`；扩展包 `chromabridge-extension`；转发器包 `chromabridge-bridge`；共享包 `chromabridge-shared`；WASM 包 `@chromabridge/wasm-simd`；CI 发布产物名 `chromabridge-release`。
- **发布产物**：扩展包 `chromabridge-extension-v1.0.0.zip`；转发器单文件 `chromabridge-bridge-v1.0.0.mjs`；MCP 配置示例 `mcp-config.example.json` 使用 `chromabridge` / `chromabridge-http`。
- **策略与原样输出**：工具结果与捕获数据（Cookie、存储、控制台、网络 / HAR / WebSocket / GraphQL、页面审计、JavaScript 输出与暂存 HAR / trace）原样返回，不做防御性脱敏 / 遮蔽；保留截断 / 体积预算 / 分页 / `select` / `omit` 投影、格式转义、策略白 / 黑名单、只读动作限制、`confirm` 门禁、SSRF / 路径白名单、精确 Origin CORS、配对码 / HMAC 与 hub 身份验证。
- **路由与安全默认值**：默认托管后台浏览器使用 `--remote-debugging-pipe`；默认路由 fail-closed（无法启动后台实例时报错而非静默回退）；后台进程剥离 `CHROME_MCP_*` 环境变量；链式代理本机中继默认要求每中继随机 `Proxy-Authorization` 凭据。
- **界面与截图**：深色主题（暖中性语义色板、WCAG AA/AAA 校验）、popup 原生全幅画框与统一圆角令牌；发包工作台基础模式实时刷新「原始报文」预览；`chrome_screenshot` 的 `savePng` 默认 `false`（仅显式 `true` 写盘），只读模式允许截图并强制 `false`，Agent 截图指引引导使用 `chrome_screenshot`。
- **文档**：README / README_zh / SECURITY / STANDALONE / ARCHITECTURE* / TROUBLESHOOTING* / AGENT_GUIDE / WEB_TOOLKIT / CONTRIBUTING* / USERSCRIPT_GUIDE / WINDOWS_INSTALL_zh / TOOLS* 与 `releases/README.md` 同步当前名称、版本与能力。

### Removed

- 移除防御性脱敏 / 遮蔽逻辑与 `--redact` / `--no-redact`、`CHROME_MCP_REDACT`、`redact` / `allowRaw` / `raw` 参数及 `redacted` 输出字段（当前行为：原样返回）。
- 清理 `tmp/`、旧版本发布目录、过时交付物（`delivery/antidebug-challenge/` 与旧 UI 截图）、过时文档（`docs/ISSUE.md`、`docs/COMPETITIVE_BASELINE_2026-12.md`、`app/native-server/install.md`、`app/native-server/README.md`、`app/chrome-extension/README.md`）、遗留空 release 目录与生成产物 / 缓存。

### Verification

- 扩展 **152 files / 1,646 passed / 1 skipped**；转发器 **15 suites / 362 passed**（+1 snapshot）；agent-guide 12/12；`packages/shared` `tools.test.mjs` 3/3；`check-manifest-version` 测试通过；`pnpm typecheck`、ESLint、Prettier 通过；`pnpm check:version` 验证 `1.0.0` 与 manifest / workspace 包一致。
- 工具数 **52**（`minimal` 9 / `core` 24 / `full` 52 + 最多 20 个动态流程工具）；静态 `tools/list` minimal 11,422 B / core 33,686 B / full 67,836 B；MCP instructions 2,449 字符。
- 体积：扩展 zip **2,773,424 B**（94 个 zip 条目）；解包 **10,216,630 B**（**77** 个文件）；`background.js` **1,414,175 B**；转发器 **1,138,747 B**；`inject-scripts` 278,436 B（16 文件）；图标 16=680 / 32=1,831 / 48=3,402 / 96=9,574 / 128=14,866 B。
- 运行要求：**Node.js 22+**，Chrome / Chromium **116+**；发布目录 13 个文件，其中 12 个由 `SHA256SUMS.txt` 校验。
