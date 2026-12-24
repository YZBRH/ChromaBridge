# 为 ChromaBridge 贡献

本文档说明 ChromaBridge 的开发环境、贡献流程、测试要求、发布流程和社区资源。

## 贡献方式

项目接受以下形式的贡献：

- 错误报告与修复
- 新功能与工具
- 文档改进
- 测试与性能优化
- 翻译与国际化
- 想法与建议

## 开始开发

### 环境要求

- **Node.js 22+** 和 **pnpm**（最新版本）用于从源码构建与测试。打包后的单文件转发器运行在
  **Node.js 22+**（运行时门槛），CI 测试 Node.js 22 与 24。
- **Chrome/Chromium 116+** 用于测试。托管后台浏览器优先使用 Chromium 或 Chrome for
  Testing；品牌版 Chrome 可能忽略 `--load-extension`。
- **Git** 用于版本控制。
- 具备 **TypeScript** 基础知识。

### 开发环境设置

1. **Fork 并克隆仓库**

```bash
git clone https://github.com/YZBRH/ChromaBridge.git
cd ChromaBridge
```

2. **安装依赖**

```bash
pnpm install
```

3. **构建独立扩展与转发器**

```bash
pnpm build:standalone
```

该命令依次构建 `shared`、打包转发器、将转发器复制到扩展中并构建扩展，输出
`app/chrome-extension/.output/chrome-mv3` 与
`app/native-server/dist-standalone/chromabridge-bridge.mjs`。

4. **在 Chrome 中加载扩展**
   - 打开 `chrome://extensions/`。
   - 启用“开发者模式”。
   - 点击“加载已解压的扩展程序”，选择 `app/chrome-extension/.output/chrome-mv3`（包含
     `manifest.json` 的目录；`pnpm dev` 会打印开发输出目录）。

## 项目结构

```text
chromabridge/
├── app/
│   ├── chrome-extension/     # Chrome 扩展 (WXT + Vue 3)
│   │   ├── entrypoints/      # 后台 service worker、弹窗、侧边栏、内容脚本、offscreen
│   │   ├── inject-scripts/   # 页面内辅助脚本（可操作性、无障碍、网页抓取）
│   │   └── tests/            # Vitest 测试
│   └── native-server/        # 独立转发器 (Fastify + TypeScript)
│       ├── src/mcp/          # MCP 工具、策略、结果预算
│       ├── src/server/       # HTTP/SSE MCP 服务器
│       ├── src/standalone/   # 单文件入口、stdio 代理、hub 复用/身份校验
│       └── src/bridge-host.ts # 扩展 WebSocket hub 与实例路由
├── packages/
│   └── shared/               # 共享工具 schema、分档、类型、GM 加密
├── scripts/                  # 构建/文档/版本/agent 指南/发布脚本
├── tests/e2e/                # 真实 Chrome E2E 冒烟套件
└── docs/                     # 文档
```

## 开发工作流

### 添加新工具

1. **在 `packages/shared/src/tools.ts` 中定义工具 schema**：

```typescript
{
  name: 'your_new_tool',
  description: 'Description of what your tool does',
  inputSchema: {
    type: 'object',
    properties: {
      // Define parameters
    },
    required: ['param1']
  }
}
```

2. **在 `app/chrome-extension/entrypoints/background/tools/browser/` 中实现工具**：

```typescript
class YourNewTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.YOUR_NEW_TOOL;

  async execute(args: YourToolParams): Promise<ToolResult> {
    // Implementation
  }
}
```

3. **在 `app/chrome-extension/entrypoints/background/tools/browser/index.ts` 中导出工具**。

4. **在相应的测试目录中添加测试**。

5. **更新工具文档**：构建 `chromabridge-shared` 后，运行
   `node scripts/generate-tools-doc.mjs` 生成 `docs/TOOLS.md` 与 `docs/TOOLS_zh.md`。不要
   手工编辑这些文件。

### 运行测试

```bash
pnpm test              # 功能测试（无覆盖率）+ 各套件耗时
pnpm test:coverage     # 各套件带覆盖率与阈值运行
pnpm test:extension    # 仅 Vitest
pnpm test:native       # 仅 Jest（无覆盖率）
pnpm test:agent-guide  # Agent 指南安装器测试
pnpm test:e2e          # 真实 Chrome E2E 冒烟套件（见下）
pnpm test:e2e:ui       # 真实 Chrome UI 交互场景
node --test scripts/check-manifest-version.test.mjs  # 版本校验脚本测试
```

- 扩展覆盖率使用 Vitest 的 `v8` provider，将 `text`、`json`、`json-summary` 与 `lcov` 报告
  写入 `app/chrome-extension/coverage/`。初始阈值以当前基线为起点（语句/行 34、分支 66、
  函数 60；覆盖率统计包含 Vue SFC）。新增测试时应提高阈值，不得降低。
- 原生覆盖率输出到 `app/native-server/coverage/`，仅在请求覆盖率（`jest --coverage`）时
  强制执行。阈值同样以略低于实测基线的值作为起点。
- 两个测试运行器都会打印各套件的实际耗时，CI 会将同一张表追加到 job summary。完整的扩展
  与原生覆盖率测试在开发机上应在约 60 秒内完成；CI 测试步骤保持在 90 秒以内。
- `pnpm --filter chromabridge-extension compile` 对 Vue SFC 运行 `vue-tsc --noEmit`（根目录
  `pnpm typecheck` 仅覆盖普通 TypeScript）。两者都是 CI 门禁。
- **生产压缩校验：** 生产构建会确定性压缩 `app/chrome-extension/inject-scripts/**`；如果构建
  产物 `.output/chrome-mv3/inject-scripts` 不是预期压缩结果，或总大小超过 272 KiB 预算，构建
  将失败。CI 在 `pnpm build:standalone` 后使用
  `CHROME_MCP_VERIFY_PRODUCTION_OUTPUT=1 pnpm --filter chromabridge-extension exec vitest run tests/build/inject-scripts-minify.test.ts --coverage=false`
  执行该检查。

### 真实 Chrome E2E 套件

`pnpm test:e2e` 使用真实 Chromium 构建运行 `tests/e2e/browser-smoke.mjs`。该套件自行启动
stdio 转发器、fixture HTTP 服务器与临时 Chromium profile，结束后清理进程和临时 profile，
覆盖：

- 转发器 `initialize` 与 `tools/list`，以及 `chrome_page_audit` 的
  `report`/`frames`/`focus`。
- 标注后的 `chrome_screenshot`。
- 多实例 `start count:2`、localStorage 隔离与临时 profile 清理。
- 扩展目录缺失时后台浏览器快速失败。

`pnpm test:e2e:ui` 运行 `tests/e2e/ui-scenarios.mjs`，前置条件与环境变量相同，覆盖测试页上的
交互式 UI 流程：`chrome_read_page` refs、`chrome_fill_form`（文本/下拉/复选/多行）、按标签
调用 `chrome_click_element`、`chrome_keyboard`，以及 `chrome_emulate` 视口覆盖与重置。

前提：先运行 `pnpm build:standalone`，并安装 Chromium/Chrome for Testing（116+）。自动发现
失败时可通过以下环境变量配置：

| 变量                            | 含义                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| `CHROME_MCP_E2E_CHROMIUM`       | Chrome/Chromium 可执行文件路径（回退 `CHROME_MCP_BROWSER_PATH`、PATH/系统） |
| `CHROME_MCP_E2E_EXTENSION_PATH` | 解压扩展目录（默认 `app/chrome-extension/.output/chrome-mv3`）              |
| `CHROME_MCP_E2E_BRIDGE_PATH`    | 单文件转发器（默认构建产物，或设置 `CHROME_MCP_E2E_BRIDGE_PATH`）           |
| `CHROME_MCP_E2E_REQUIRE=1`      | 缺少前提时失败而不是跳过                                                    |
| `CHROME_MCP_E2E_SKIP=1`         | 强制跳过                                                                    |
| `CHROME_MCP_E2E_KEEP_TMP=1`     | 保留临时目录便于调试                                                        |
| `CHROME_MCP_E2E_TIMEOUT_MS`     | 单次请求超时（默认 120000）                                                 |

缺少 Chromium 或扩展/转发器构建时，套件会打印 `E2E SKIP` 信息并以状态码 0 退出（除非设置
`CHROME_MCP_E2E_REQUIRE=1`）。CI 会先执行构建并设置 `REQUIRE=1`，因此缺少前提会导致任务失败。

### CI 任务

- **质量门禁（Node 22 与 24）** — 安装依赖、构建 shared、校验生成的工具文档一致
  （`generate-tools-doc.mjs` + `git diff --exit-code`）、类型检查、Vue SFC 类型检查、全包
  ESLint、Prettier 检查（文档/脚本/E2E/原生源码及所有包的变更文件）、带覆盖率测试、
  agent 指南测试、版本脚本测试、构建独立产物、生产压缩校验；在 Node 22 上额外执行打包与
  校验和验证。
- **真实 Chrome E2E（Linux）** — 在 Node 22 下安装 Chrome for Testing 与 Xvfb，运行
  `pnpm build:standalone` 后执行 `pnpm test:e2e` 与 `pnpm test:e2e:ui`。
- **OS 冒烟（Windows、macOS）** — Node 22 安装依赖、构建 shared、类型检查、agent 指南与
  版本脚本测试。

### 格式化（Prettier）

格式统一由 Prettier 负责：配置位于 `.prettierrc.json`，忽略规则位于 `.prettierignore`。
ESLint 配置末尾引入 `eslint-config-prettier`，避免 lint 与格式化规则冲突。

- 全量格式化：`pnpm format`（调用各包的 `prettier --write` 脚本）。
- 格式化单个文件：`pnpm exec prettier --write <路径>`；校验使用
  `pnpm exec prettier --check <路径>`。
- CI 会检查全部文档/声明/工作流/校验脚本/E2E 测试，以及 `packages/shared/src`、
  `app/native-server/src` 和 `app/chrome-extension/**`（生成产物除外）。部分历史源码尚未
  通过 Prettier 格式化，因此 CI 对所有包检查变更文件。提交 PR 前应格式化所有修改的文件。

### Firefox 构建（实验性）

`app/chrome-extension/package.json` 中的 `dev:firefox`、`build:firefox`、`zip:firefox`
使用 WXT 的 Firefox 目标。这些目标属于**实验性、未验证**功能：CI、发布打包与文档只覆盖
Chrome/Chromium 116+。不要将 Firefox 产物纳入发布。

### 发布流程

发布由 `.github/workflows/release.yml` 驱动，并在本地同步一份 `releases/` 用于测试。

1. **同步版本号。** 以下位置统一使用同一版本 `X.Y.Z`：根 `package.json`、
   `app/chrome-extension/package.json`、`app/native-server/package.json`、
   `packages/shared/package.json`，以及 `app/native-server/src/constant/index.ts` 中的
   `PRODUCT_VERSION`。在 `CHANGELOG.md` 顶部新增对应小节
   `## [X.Y.Z] - YYYY-MM-DD`。同时更新 `README.md` / `README_zh.md` 的版本徽章、发布包
   链接与测试统计数字，以及 `releases/README.md`。
2. **构建与校验。** 运行 `pnpm install`、`pnpm build:standalone`、
   `pnpm --filter chromabridge-extension zip`、`pnpm test`、`pnpm typecheck`、`pnpm lint`
   与 `pnpm --filter chromabridge-extension compile`。`pnpm check:version` 校验所有包版本、
   构建出的 manifest、`PRODUCT_VERSION` 与 `CHANGELOG.md` 最新版本是否与根 `package.json`
   一致。
3. **CI 发布打包。** 推送 `vX.Y.Z` 标签（或使用已有标签手动触发工作流）会运行发布工作流：
   校验标签与包版本一致，重新运行类型检查/lint/测试，构建单文件转发器与扩展 zip，然后将
   12 个文件放入 `release-staging/`：`chromabridge-extension-vX.Y.Z.zip`、
   `chromabridge-bridge-vX.Y.Z.mjs`、`使用说明.md`（复制自 `docs/INSTALL_zh.md`）、
   `插件编写手册.md`（复制自 `docs/USERSCRIPT_GUIDE_zh.md`）、`TOOLS.md`、
   `mcp-config.example.json`、`RELEASE_NOTES.md`（由 `scripts/extract-release-notes.mjs`
   从 `CHANGELOG.md` 提取）、`SECURITY.md`、`THIRD_PARTY_NOTICES.md`、`LICENSE`、
   `LICENSES/GPL-3.0.txt` 与 `LICENSES/MPL-2.0.txt`。随后使用
   `scripts/release-checksums.mjs` 生成 `SHA256SUMS.txt`，通过 `sha256sum -c` 校验，将目录
   打包为 `chromabridge-vX.Y.Z.zip`，并作为唯一的 GitHub Release 资产发布，发布正文为
   `RELEASE_NOTES.md`。
4. **本地 `releases/` 同步。** `releases/` 已被 **gitignore**，仅用于本地测试，不得提交。
   本地构建完成后运行 `pnpm sync:release`（`scripts/sync-release.mjs`），将同样的 12 个
   产物复制到 `releases/vX.Y.Z/`，重新生成 `SHA256SUMS.txt`，并刷新
   `releases/README.md` 中该版本的文件表。脚本可幂等重复执行，不改动历史版本目录，并校验
   校验和。每个发布目录都必须包含 `插件编写手册.md`（约定见 `releases/README.md`）。

### 代码风格指南

- **TypeScript**：使用严格的 TypeScript 和适当的类型。
- **ESLint**：遵循配置的 ESLint 规则（`pnpm lint`）。
- **Prettier**：使用 Prettier 格式化代码（`pnpm format`）。
- **命名**：使用描述性名称并遵循现有模式。
- **注释**：为公共 API 添加 JSDoc 注释。
- **错误处理**：显式且妥善地处理错误。

## Pull Request 流程

1. **创建功能分支**

```bash
git checkout -b feature/your-feature-name
```

2. **进行更改**
   - 遵循代码风格指南。
   - 为新功能添加测试。
   - 根据需要更新文档。

3. **测试更改**
   - 确保所有现有测试通过。
   - 手动测试 Chrome 扩展。
   - 验证 MCP 协议兼容性。

4. **提交更改**

```bash
git add .
git commit -m "feat: 添加您的功能描述"
```

项目使用[约定式提交](https://www.conventionalcommits.org/)：

- `feat:` 用于新功能
- `fix:` 用于错误修复
- `docs:` 用于文档更改
- `test:` 用于添加测试
- `refactor:` 用于代码重构

5. **推送并创建 Pull Request**

```bash
git push origin feature/your-feature-name
```

## 错误报告

错误报告应包含以下信息：

- **环境**：操作系统、Chrome 版本、Node.js 版本。
- **重现步骤**：清晰的分步说明。
- **预期行为**：应当发生的行为。
- **实际行为**：实际发生的行为。
- **截图/日志**：如适用。
- **MCP 客户端**：使用的 MCP 客户端（Claude Desktop 等）。

## 功能请求

功能请求应包含以下信息：

- **用例**：为什么需要该功能。
- **建议解决方案**：该功能应当如何工作。
- **替代方案**：考虑过的替代解决方案。
- **附加上下文**：截图、示例等。

## 开发技巧

### 调试 Chrome 扩展

- 使用 Chrome DevTools 调试扩展弹窗和后台脚本。
- 检查 `chrome://extensions/` 查看扩展错误，重新构建后在扩展页刷新（Chrome 可能缓存旧
  service worker）。
- 使用 `console.log` 进行调试。
- 查看转发器 stderr 中的配对、hub 与后台浏览器日志（`Extension authenticated`、
  `[BackgroundBrowser]`）。独立转发器没有原生消息连接与日志目录。
- 使用 `chrome://extensions` 与 popup 配对状态，确认扩展与转发器使用相同的配对码和端口。

### 测试 MCP 协议

- 使用 MCP Inspector 进行协议调试。
- 使用不同的 MCP 客户端测试（Claude Desktop、自定义客户端）。
- 验证工具 schema 和响应符合 MCP 规范。
- 修改工具 schema 后，运行 `node scripts/generate-tools-doc.mjs` 重新生成
  `docs/TOOLS.md` 与 `docs/TOOLS_zh.md`，不要手工编辑。
- 版本相关改动后运行 `pnpm check:version`；修改 `docs/AGENT_GUIDE.md` 后运行
  `pnpm test:agent-guide`，安装器测试覆盖指南安装流程。

### 许可证与第三方声明

项目采用 MIT 许可证（`LICENSE`）。第三方数据与资源（Wappalyzer 数据集 GPL-3.0、axe-core
MPL-2.0、UA 预设等）记录在 `THIRD_PARTY_NOTICES.md`，GPL-3.0 与 MPL-2.0 全文位于
`LICENSES/`。新增第三方依赖、资源或数据集时，应更新 `THIRD_PARTY_NOTICES.md`，必要时在
`LICENSES/` 下添加许可证全文。

## 资源

- [模型上下文协议规范](https://modelcontextprotocol.io/)
- [Chrome 扩展开发](https://developer.chrome.com/docs/extensions/)
- [WXT 框架文档](https://wxt.dev/)
- [TypeScript 手册](https://www.typescriptlang.org/docs/)

## 社区

- **GitHub Issues**：错误报告和功能请求。
- **GitHub Discussions**：问题和一般讨论。
- **Pull Requests**：代码贡献。

## 许可证

向 ChromaBridge 提交的贡献以 MIT 许可证授权。

## 贡献者指南

### 新贡献者

初次参与开源的贡献者可从以下步骤开始：

1. **从小处开始**：寻找标有 `good first issue` 的问题。
2. **阅读代码**：熟悉项目结构和编码风格。
3. **提问**：在 GitHub Discussions 中提问。
4. **学习工具**：熟悉 Git、GitHub、TypeScript 等工具。

### 经验丰富的贡献者

- **架构改进**：提出系统级改进建议。
- **性能优化**：识别和修复性能瓶颈。
- **新功能**：设计和实现复杂的新功能。
- **支持新贡献者**：帮助新贡献者入门。

### 文档贡献

- **API 文档**：改进工具文档和示例。
- **教程**：创建使用指南和最佳实践。
- **翻译**：将文档翻译为其他语言。
- **视频内容**：创建演示视频和教程。

### 测试贡献

- **单元测试**：为新功能编写测试。
- **集成测试**：测试组件间的交互。
- **性能测试**：进行基准测试并检测性能回归。
- **用户测试**：在真实场景中执行功能测试。

## 贡献者认可

贡献者可通过以下方式获得认可：

- **README 致谢**：在项目 README 中列出贡献者。
- **发布说明**：在版本发布说明中致谢贡献者。
- **贡献者徽章**：在 GitHub 个人资料上展示贡献者徽章。
- **社区认可**：在社区讨论中致谢贡献者。
