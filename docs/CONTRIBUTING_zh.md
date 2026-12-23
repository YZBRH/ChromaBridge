# 贡献指南 🤝

感谢您对霁桥（ChromaBridge）项目的贡献兴趣！本文档为贡献者提供指南和信息。

## 🎯 如何贡献

我们欢迎多种形式的贡献：

- 🐛 错误报告和修复
- ✨ 新功能和工具
- 📚 文档改进
- 🧪 测试和性能优化
- 🌐 翻译和国际化
- 💡 想法和建议

## 🚀 开始贡献

### 环境要求

- **Node.js 22+** 和 **pnpm**（最新版本）用于从源码构建与测试。打包后的单文件转发器本身运行在 **Node.js 22+**（运行时门槛），CI 测试 Node.js 22 与 24。
- **Chrome/Chromium 116+** 用于测试。托管后台浏览器优先使用 Chromium 或 Chrome for Testing；品牌版 Chrome 可能忽略 `--load-extension`。
- **Git** 版本控制
- **TypeScript** 知识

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

会依次构建 shared → 打包转发器 → 复制进扩展 → 构建扩展，输出 `app/chrome-extension/.output/chrome-mv3` 与 `app/native-server/dist-standalone/chromabridge-bridge.mjs`。

4. **在 Chrome 中加载扩展**
   - 打开 `chrome://extensions/`
   - 启用"开发者模式"
   - 点击"加载已解压的扩展程序"，选择 `app/chrome-extension/.output/chrome-mv3`（包含 `manifest.json` 的目录；`pnpm dev` 会打印开发输出目录）

## 🏗️ 项目结构

```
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

## 🛠️ 开发工作流

### 添加新工具

1. **在 `packages/shared/src/tools.ts` 中定义工具模式**：

```typescript
{
  name: 'your_new_tool',
  description: '描述您的工具功能',
  inputSchema: {
    type: 'object',
    properties: {
      // 定义参数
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
    // 实现
  }
}
```

3. **在 `app/chrome-extension/entrypoints/background/tools/browser/index.ts` 中导出工具**

4. **在相应的测试目录中添加测试**
5. **更新工具文档**：构建 `chromabridge-shared` 后运行 `node scripts/generate-tools-doc.mjs` 生成 `docs/TOOLS.md` / `docs/TOOLS_zh.md`（不要手改）

### 运行测试

```bash
pnpm test              # 快速功能测试（无覆盖率）+ 各套件耗时
pnpm test:coverage     # 各套件带覆盖率与阈值运行
pnpm test:extension    # 仅 Vitest
pnpm test:native       # 仅 Jest（无覆盖率）
pnpm test:agent-guide  # Agent 指南安装器测试
pnpm test:e2e          # 真实 Chrome E2E 冒烟套件（见下）
pnpm test:e2e:ui       # 真实 Chrome UI 交互场景
node --test scripts/check-manifest-version.test.mjs  # 版本校验脚本测试
```

### 真实 Chrome E2E 套件

`pnpm test:e2e` 运行 `tests/e2e/browser-smoke.mjs`。它会自行启动 stdio 转发器、本地
HTTP 测试页面与临时 Chromium 实例，结束后清理进程和临时 profile，覆盖：

- 转发器 `initialize` + `tools/list`，`chrome_page_audit` 的 `report`/`frames`/`focus`
- `chrome_screenshot` 标注
- 多实例 `start count:2`、localStorage 隔离与临时 profile 清理
- 扩展目录缺失时后台浏览器快速失败

`pnpm test:e2e:ui` 运行 `tests/e2e/ui-scenarios.mjs`，前置条件与环境变量相同，覆盖测试页上的
交互式 UI 流程：`chrome_read_page` refs、`chrome_fill_form`（文本/下拉/复选/多行）、按标签
`chrome_click_element`、`chrome_keyboard`，以及 `chrome_emulate` 视口覆盖与重置。

前提：先运行 `pnpm build:standalone`，并安装 Chromium/Chrome for Testing（116+）。可用环境
变量覆盖自动发现：

| 变量                            | 含义                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| `CHROME_MCP_E2E_CHROMIUM`       | Chrome/Chromium 可执行文件（回退 `CHROME_MCP_BROWSER_PATH`、PATH/系统路径） |
| `CHROME_MCP_E2E_EXTENSION_PATH` | 解压扩展目录（默认 `app/chrome-extension/.output/chrome-mv3`）              |
| `CHROME_MCP_E2E_BRIDGE_PATH`    | 单文件转发器（默认构建产物，或设置 `CHROME_MCP_E2E_BRIDGE_PATH`）           |
| `CHROME_MCP_E2E_REQUIRE=1`      | 缺少前提时失败而不是跳过                                                    |
| `CHROME_MCP_E2E_SKIP=1`         | 强制跳过                                                                    |
| `CHROME_MCP_E2E_KEEP_TMP=1`     | 保留临时目录便于调试                                                        |
| `CHROME_MCP_E2E_TIMEOUT_MS`     | 单次请求超时（默认 120000）                                                 |

缺少 Chromium 或扩展/转发器构建时，套件会打印清晰的 `E2E SKIP` 信息并以 0 退出（除非设置
`CHROME_MCP_E2E_REQUIRE=1`）。CI 会先构建并设置 `REQUIRE=1`，因此缺少前提会直接失败。

- **生产压缩守卫：** 生产构建会确定性压缩 `app/chrome-extension/inject-scripts/**`，并校验
  构建产物 `.output/chrome-mv3/inject-scripts` 必须是预期压缩结果且总量不超过 272 KiB。CI 在
  `pnpm build:standalone` 后以 `CHROME_MCP_VERIFY_PRODUCTION_OUTPUT=1 pnpm --filter
chromabridge-extension exec vitest run tests/build/inject-scripts-minify.test.ts --coverage=false`
  强制执行。

### CI 任务

- **质量门禁（Node 22 与 24）** — 安装、构建 shared、校验生成的工具文档一致、类型检查、
  Vue SFC 类型检查、全包 ESLint、Prettier 检查（文档/脚本/E2E/原生源码及所有包的变更
  文件）、带覆盖率测试、agent 指南测试、版本脚本测试、构建独立产物、生产压缩守卫；Node 22
  上额外执行打包与校验和验证。
- **真实 Chrome E2E（Linux）** — Node 22 下安装 Chrome for Testing 与 Xvfb，运行
  `pnpm build:standalone` 后执行 `pnpm test:e2e` 与 `pnpm test:e2e:ui`。
- **OS 冒烟（Windows、macOS）** — Node 22 安装依赖、构建 shared、类型检查、agent 指南与
  版本脚本测试。

### 格式化（Prettier）

格式统一由 Prettier 负责：配置在 `.prettierrc.json`，忽略规则在 `.prettierignore`；
ESLint 配置末尾引入 `eslint-config-prettier`，避免格式规则冲突。

- 全量格式化：`pnpm format`（调用各包的 `prettier --write` 脚本）。
- 格式化单个文件：`pnpm exec prettier --write <路径>`；校验用
  `pnpm exec prettier --check <路径>`。
- CI 会检查全部文档/声明/工作流/校验脚本/E2E 测试，以及 `packages/shared/src`、
  `app/native-server/src`、`app/chrome-extension/**`（生成产物除外）。部分历史源码尚未
  Prettier 化，因此 CI 对所有包检查变更文件——提交 PR 前请先格式化你修改的文件。

### Firefox 构建（实验性）

`app/chrome-extension/package.json` 中的 `dev:firefox`、`build:firefox`、`zip:firefox`
使用 WXT 的 Firefox 目标。它们属于**实验性、未验证**功能：CI、发布打包与文档只覆盖
Chrome/Chromium 116+。不要把 Firefox 产物纳入发布。

### 发布流程

发布由 `.github/workflows/release.yml` 驱动，并在本地同步一份 `releases/` 便于测试。

1. **同步版本号。** 以下位置统一为同一版本 `X.Y.Z`：根 `package.json`、
   `app/chrome-extension/package.json`、`app/native-server/package.json`、
   `packages/shared/package.json`、`app/native-server/src/constant/index.ts` 的
   `PRODUCT_VERSION`，并在 `CHANGELOG.md` 顶部新增对应小节
   `## [X.Y.Z] - YYYY-MM-DD`。同时更新 `README.md` / `README_zh.md` 的版本徽章、发布包
   链接与测试统计数字（以及 `releases/README.md`）。
2. **构建与校验。** 运行 `pnpm install`、`pnpm build:standalone`、
   `pnpm --filter chromabridge-extension zip`、`pnpm test`、`pnpm typecheck`、
   `pnpm lint`、`pnpm --filter chromabridge-extension compile`。`pnpm check:version` 会校验
   所有包版本、构建出的 manifest、`PRODUCT_VERSION` 与 `CHANGELOG.md` 最新版本是否与根
   `package.json` 一致。
3. **CI 发布打包。** 推送 `vX.Y.Z` 标签（或用已有标签手动触发工作流）会运行发布工作流：
   校验标签与包版本一致、重跑类型检查/lint/测试、构建单文件转发器与扩展 zip，然后把
   12 个文件放入 `release-staging/`：`chromabridge-extension-vX.Y.Z.zip`、
   `chromabridge-bridge-vX.Y.Z.mjs`、`使用说明.md`（复制自 `docs/INSTALL_zh.md`）、
   `插件编写手册.md`（复制自 `docs/USERSCRIPT_GUIDE.md`）、`TOOLS.md`、
   `mcp-config.example.json`、`RELEASE_NOTES.md`（由 `scripts/extract-release-notes.mjs`
   从 `CHANGELOG.md` 提取）、`SECURITY.md`、`THIRD_PARTY_NOTICES.md`、`LICENSE`、
   `LICENSES/GPL-3.0.txt` 与 `LICENSES/MPL-2.0.txt`。随后用
   `scripts/release-checksums.mjs` 生成 `SHA256SUMS.txt`、以 `sha256sum -c` 校验，打包为
   整合压缩包 `chromabridge-vX.Y.Z.zip`，并作为唯一 GitHub Release 资产发布（发布正文为
   `RELEASE_NOTES.md`）。
4. **本地 `releases/` 同步。** `releases/` 已被 **gitignore**，仅用于本地测试，切勿提交。
   本地构建完成后运行 `pnpm sync:release`（`scripts/sync-release.mjs`），把同样 12 个
   产物复制到 `releases/vX.Y.Z/`、重新生成 `SHA256SUMS.txt`，并刷新
   `releases/README.md` 中该版本的文件表。脚本可幂等重复执行，不改动历史版本目录，并校验
   校验和。每个发布目录都必须包含 `插件编写手册.md`（见 `releases/README.md` 约定）。

### 代码风格指南

- **TypeScript**：使用严格的 TypeScript 和适当的类型
- **ESLint**：遵循配置的 ESLint 规则（`pnpm lint`）
- **Prettier**：使用 Prettier 格式化代码（`pnpm format`）
- **命名**：使用描述性名称并遵循现有模式
- **注释**：为公共 API 添加 JSDoc 注释
- **错误处理**：始终优雅地处理错误

## 📝 Pull Request 流程

1. **创建功能分支**

```bash
git checkout -b feature/your-feature-name
```

2. **进行更改**
   - 遵循代码风格指南
   - 为新功能添加测试
   - 如需要，更新文档

3. **测试您的更改**
   - 确保所有现有测试通过
   - 手动测试 Chrome 扩展
   - 验证 MCP 协议兼容性

4. **提交您的更改**

```bash
git add .
git commit -m "feat: 添加您的功能描述"
```

我们使用 [约定式提交](https://www.conventionalcommits.org/)：

- `feat:` 用于新功能
- `fix:` 用于错误修复
- `docs:` 用于文档更改
- `test:` 用于添加测试
- `refactor:` 用于代码重构

5. **推送并创建 Pull Request**

```bash
git push origin feature/your-feature-name
```

## 🐛 错误报告

报告错误时，请包含：

- **环境**：操作系统、Chrome 版本、Node.js 版本
- **重现步骤**：清晰的分步说明
- **预期行为**：应该发生什么
- **实际行为**：实际发生了什么
- **截图/日志**：如果适用
- **MCP 客户端**：您使用的 MCP 客户端（Claude Desktop 等）

## 💡 功能请求

对于功能请求，请提供：

- **用例**：为什么需要这个功能？
- **建议解决方案**：它应该如何工作？
- **替代方案**：考虑过的任何替代解决方案？
- **附加上下文**：截图、示例等

## 🔧 开发技巧

### 调试 Chrome 扩展

- 使用 Chrome DevTools 调试扩展弹窗和后台脚本
- 检查 `chrome://extensions/` 查看扩展错误，重新构建后在扩展页刷新（Chrome 可能缓存旧 service worker）
- 使用 `console.log` 语句进行调试
- 查看转发器 stderr 中的配对、hub 与后台浏览器日志（`Extension authenticated`、`[BackgroundBrowser]`）；独立转发器没有原生消息连接与日志目录
- 用 `chrome://extensions` 与 popup 状态确认扩展配对码和端口与转发器一致

### 测试 MCP 协议

- 使用 MCP Inspector 进行协议调试
- 使用不同的 MCP 客户端测试（Claude Desktop、自定义客户端）
- 验证工具模式和响应符合 MCP 规范
- 修改工具 schema 后运行 `node scripts/generate-tools-doc.mjs` 重新生成 `docs/TOOLS.md` / `docs/TOOLS_zh.md`，不要手改
- 版本相关改动后运行 `pnpm check:version`；修改 `docs/AGENT_GUIDE.md` 后运行 `pnpm test:agent-guide`

### 许可证与第三方声明

项目采用 MIT 许可证（`LICENSE`）。第三方数据/资源（Wappalyzer 数据集 GPL-3.0、axe-core
MPL-2.0、UA 预设等）记录在 `THIRD_PARTY_NOTICES.md`，GPL-3.0 与 MPL-2.0 全文位于
`LICENSES/`。新增第三方依赖、资源或数据集时，请更新 `THIRD_PARTY_NOTICES.md`，必要时在
`LICENSES/` 下添加许可证全文。

## 📚 资源

- [模型上下文协议规范](https://modelcontextprotocol.io/)
- [Chrome 扩展开发](https://developer.chrome.com/docs/extensions/)
- [WXT 框架文档](https://wxt.dev/)
- [TypeScript 手册](https://www.typescriptlang.org/docs/)

## 🤝 社区

- **GitHub Issues**：用于错误报告和功能请求
- **GitHub Discussions**：用于问题和一般讨论
- **Pull Requests**：用于代码贡献

## 📄 许可证

通过为霁桥做贡献，您同意您的贡献将在 MIT 许可证下获得许可。

## 🎯 贡献者指南

### 新手贡献者

如果您是第一次为开源项目做贡献：

1. **从小处开始**：寻找标有 "good first issue" 的问题
2. **阅读代码**：熟悉项目结构和编码风格
3. **提问**：在 GitHub Discussions 中提出问题
4. **学习工具**：了解 Git、GitHub、TypeScript 等工具

### 经验丰富的贡献者

- **架构改进**：提出系统级改进建议
- **性能优化**：识别和修复性能瓶颈
- **新功能**：设计和实现复杂的新功能
- **指导新手**：帮助新贡献者入门

### 文档贡献

- **API 文档**：改进工具文档和示例
- **教程**：创建使用指南和最佳实践
- **翻译**：帮助翻译文档到其他语言
- **视频内容**：创建演示视频和教程

### 测试贡献

- **单元测试**：为新功能编写测试
- **集成测试**：测试组件间的交互
- **性能测试**：基准测试和性能回归检测
- **用户测试**：真实场景下的功能测试

## 🏆 贡献者认可

我们重视每一个贡献，无论大小。贡献者将在以下方式获得认可：

- **README 致谢**：在项目 README 中列出贡献者
- **发布说明**：在版本发布说明中感谢贡献者
- **贡献者徽章**：GitHub 个人资料上的贡献者徽章
- **社区认可**：在社区讨论中的特别感谢

感谢您考虑为霁桥做贡献！您的参与使这个项目变得更好。
