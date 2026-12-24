# 第三方许可声明

> 本文件为 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 的中文翻译，仅供中文读者参考。如中英文表述存在歧义，以英文原文为准；许可证名称、法律条款及完整许可文本保留英文原文，完整文本见 `LICENSES/` 目录。

霁桥（ChromaBridge）的「Web 工具集」模块复用或参考了以下第三方项目与数据集。各原项目的版权归其各自作者所有。

## 技术栈指纹

- **Wappalyzer 技术指纹数据集（社区续维护版本，7,699 项）**（`app/chrome-extension/public/toolkit/tech/db.json`）
  - 来源：Wappalyzer 数据集及其社区续维护版本（`oasm-platform/webappanalyzer`，经 `simple-wappalyzer` 2.0.4 获取）
  - 许可证：**GPL-3.0**（GNU General Public License，版本 3）。完整许可文本见本仓库 `LICENSES/GPL-3.0.txt`。
  - 说明：本项目直接打包该数据集，用于本地页面技术识别。分发包含该数据集的构建产物时，应遵守 GPL-3.0 规定的相关义务。
  - 技术图标不随扩展打包，仅在识别出对应技术后，按其图标文件名从 `https://www.wappalyzer.com/images/icons/` 按需加载；加载失败时使用本地首字母回退。
  - 本项目另行加入了 8 条自有指纹（腾讯 Aegis、灯塔、EWP、图统计、Galileo，华为云 WAF，阿里云 WAF，百度云加速），上述指纹不属于 Wappalyzer 数据集。

## UA 预设

- **User-Agent Switcher and Manager 0.7.3**（`app/chrome-extension/public/toolkit/ua/catalog.json`）
  - 来源：<https://webextension.org/listing/useragent-switcher.html>
  - 说明：UA 预设目录取自该扩展的数据文件。

## 可访问性审计

- **axe-core 4.14.1**（`app/chrome-extension` 的依赖；`axe-core/axe.min.js` 作为独立构建产物 `axe/axe.min.js` 随扩展打包）
  - 来源：Deque Systems，<https://github.com/dequelabs/axe-core>（npm `axe-core@4.14.1`）
  - 许可证：**MPL-2.0**（Mozilla Public License, Version 2.0）。完整许可文本见本仓库 `LICENSES/MPL-2.0.txt`（上游：<https://www.mozilla.org/MPL/2.0/>）。
  - 说明：`chrome_page_audit` 的 `engine:"axe"` 仅在显式请求可访问性审计时，通过 `chrome.scripting.executeScript({files})` 将该未经修改的构建产物注入目标 frame 的隔离世界；其不作为常驻内容脚本，也不在扩展启动时加载。MPL-2.0 仅适用于 axe-core 及其文件级修改（本项目未作修改），不改变本项目自身代码的 MIT 许可。对应源代码可通过上述上游仓库或 npm 包获取。

## 功能设计参考

以下能力均为独立实现，未复制源代码，仅在交互方式与规则模型上参考了下列项目：

- **ModHeader 7.0.17**：请求头、响应头与重定向的 profile 模型。
- **FoxyProxy 9.7**：代理模式（系统 / 直连 / 固定 / PAC / 按规则）与代理认证。
- **WebRTC Protect 0.2.7**：WebRTC IP 策略与设备枚举屏蔽方案。

## 许可证与 GPL-3.0 源码提供

- 本项目自身代码以 **MIT** 许可证发布，完整文本见仓库根目录 `LICENSE`。每个 GitHub Release 发布的整合压缩包 `chromabridge-vX.Y.Z.zip` 均同时附带 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
- 上述 Wappalyzer 技术指纹数据集按 **GPL-3.0** 分发。GPL-3.0 完整文本随仓库提供于 `LICENSES/GPL-3.0.txt`（上游：<https://www.gnu.org/licenses/gpl-3.0.txt>）；MPL-2.0 完整文本随仓库提供于 `LICENSES/MPL-2.0.txt`。
- 对应源码提供（GPL-3.0 §3）：该数据集来自 `oasm-platform/webappanalyzer`（<https://github.com/oasm-platform/webappanalyzer>）及 `simple-wappalyzer` 2.0.4；经本项目筛选、派生后，由仓库内 `scripts/build-tech-scan-db.mjs` 生成 `app/chrome-extension/public/toolkit/tech/db.json` 与 `db.scan.json`。上述脚本与源数据均在本仓库公开；自本版本发布之日起至少三年内，可通过同一仓库或联系发布者获取对应源码。
- GPL-3.0 仅适用于上述第三方数据集及其派生数据文件，不改变本项目自身代码的 MIT 许可。
