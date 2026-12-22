# Changelog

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

- 扩展 **155 files / 1,656 passed / 1 skipped**；转发器 **15 suites / 362 passed**（+1 snapshot）；agent-guide 12/12；`check-manifest-version` 5/5；`pnpm typecheck`、ESLint、Prettier 与 `pnpm check:version` 通过。
- 发布产物：`releases/v1.0.1/` 提供扩展包 `chromabridge-extension-v1.0.1.zip`（**2,824,780 B**，97 个 zip 条目；解包 **10,397,468 B** / **80** 个文件）、单文件转发器 `chromabridge-bridge-v1.0.1.mjs`（**1,138,751 B**）、完整文档、许可文本与 `SHA256SUMS.txt`。运行要求：**Node.js 22+**，Chrome / Chromium **116+**。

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
