# 霁桥 ChromaBridge v1.0.1 — 界面本地化与布局修复

v1.0.1 是 v1.0.0 之后的维护版本，集中修复中文 / English 实时切换（`uiLocale`）时的布局、混合语言文案与实时更新问题，覆盖 popup、builder、welcome、安装页、侧边栏、工具集、用户脚本、工作流、response viewer 以及注入浮层。功能集合与 v1.0.0 保持一致；扩展 ID、默认端口、配对方式、`CHROME_MCP_*` 环境变量与配置路径不变；manifest、转发器 `PRODUCT_VERSION` 与所有包版本统一为 **1.0.1**。

- 版本：**1.0.1**；Chrome / Chromium **116+**；**Node.js 22+**。
- 扩展包：`chromabridge-extension-v1.0.1.zip`（2,818,879 B，约 2.82 MB；解压 10,376,910 B / 79 个文件）。
- 转发器：`chromabridge-bridge-v1.0.1.mjs`（1,138,747 B，约 1.14 MB，零依赖单文件）。
- 随包 13 个文件，其中 12 个由 `SHA256SUMS.txt` 校验（`SHA256SUMS.txt` 自身除外）。

## 主要修复

### 语言切换与共享组件

- `LanguageToggle` 使用固定宽度，中 / EN 切换时不再挤压相邻控件或导致头部抖动。
- 新增共享本地化辅助模块（`localized-message.ts`、`parser-warnings.ts`、`workflow-errors.ts` 及工具集消息规则），缓存的提示 / 警告在切换语言后实时重译，不再保留旧语言文案。
- 补齐各页面遗漏的英文 / 中文消息条目，中文 / English 切换无需重新加载扩展。

### popup、builder、welcome 与安装页

- popup：修复头部、记录行与工具磁贴在中文 / English 长度切换时的换行与对齐；省略显示的名称补充 `title` 提示。
- builder：修复顶栏、触发器面板（TriggerPanel）与重命名标题在双语切换时的布局抖动和溢出；属性表单渲染器与字段选择器的混合语言文案统一本地化。
- welcome / install：修复切换语言后的布局；安装页图标加载失败时回退到默认图标，解析警告随语言实时更新。

### 侧边栏、工具集、用户脚本与工作流

- 侧边栏导航与页面标题在双语切换下保持稳定；工具集标签页、网格、分段控件与行内元素支持换行，下拉选择框宽度固定。
- 工具集混合语言消息本地化，警告 / 徽标在语言切换后实时更新；被省略的名称补全 `title`。
- 用户脚本视图、工作流列表与工作流视图修复双语布局与消息本地化；response viewer 页面标题与界面文案随语言更新。

### 注入浮层与注入脚本

- 元素标注（Element Marker）：修复浮层挂载位置并适配响应式尺寸。
- 录制器：修复控件溢出，步骤列表随录制实时更新本地化文案。
- 代理提示（proxy indicator）：支持窄宽度换行。
- 元素选择器与无障碍助手：修复令牌 / 底栏布局与本地化显示。

## 体积与测试

- **体积**：扩展 zip **2,818,879 B**（96 个 zip 条目）；解包 **10,376,910 B**（**79** 个文件）；`background.js` **1,439,789 B**；转发器 **1,138,747 B**；`inject-scripts` **276,213 B**（16 文件，269.7 KiB，低于 272 KiB 预算）。
- **测试**：扩展 **152 files / 1,646 passed / 1 skipped**；转发器 **15 suites / 362 passed**（+1 snapshot）；agent-guide **12/12**；`check-manifest-version` **5/5**；`pnpm typecheck`、ESLint、Prettier 与 `pnpm check:version` 全部通过。
- **运行要求**：**Node.js 22+**；Chrome / Chromium **116+**。

## 兼容性与升级

- 扩展 ID `cdkefhjjhbjddbbgginjcefgiamkkghp`、默认端口 `12307`、配对码方式与设置保存位置不变；策略设置、站点分组、UA、代理规则、后台 profile 与用户脚本数据自动沿用。
- 升级：解压 `chromabridge-extension-v1.0.1.zip` 覆盖扩展目录并在 `chrome://extensions` 点击「重新加载」；替换为 `chromabridge-bridge-v1.0.1.mjs`，配对码保持不变。因工具 schema、instructions 与只读策略在转发器侧，请成对替换扩展与转发器，并在 MCP 客户端刷新 / 重连。
- 项目级 Agent 指南：重新运行 `pnpm agent:init -- --dir <项目>` 可迁移旧 `.claude/chrome-mcp-plus.md` 与标记块到 `.claude/chromabridge.md`。

## 文件（13）

- `chromabridge-extension-v1.0.1.zip`
- `chromabridge-bridge-v1.0.1.mjs`
- `插件编写手册.md`
- `使用说明.md`
- `TOOLS.md`
- `SECURITY.md`
- `THIRD_PARTY_NOTICES.md`
- `LICENSE`
- `LICENSES/GPL-3.0.txt`
- `LICENSES/MPL-2.0.txt`
- `mcp-config.example.json`
- `RELEASE_NOTES.md`
- `SHA256SUMS.txt`

校验和（12 项，含 `LICENSES/`、使用说明与本文件）：

```bash
cd releases/v1.0.1 && sha256sum -c SHA256SUMS.txt
```
