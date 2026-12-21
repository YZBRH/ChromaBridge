import { defineMessages } from '../types';

// Full-page strings: welcome, install, builder, response viewer (key prefix: `pages.`).
export default defineMessages({
  zhCN: {
    'pages.welcome.title': 'ChromaBridge',
    'pages.welcome.subtitle': '扩展安装完成后，只需完成这一步。',
    'pages.welcome.docsButton': '故障排查文档',
    'pages.welcome.bridgeTitle': '单文件转发器（零安装）',
    'pages.welcome.bridgeDesc':
      '下载一个约 2 MB 的 .mjs 文件即可，无需 npm 全局安装、无需注册原生消息宿主。',
    'pages.welcome.tokenHint':
      '推荐用环境变量 CHROME_MCP_BRIDGE_TOKEN 传入配对码（也支持 --token），并在扩展弹窗中输入同一个值。生成方式：',
    'pages.welcome.downloadBridge': '下载 chromabridge-bridge.mjs',
    'pages.welcome.copy': '复制',
    'pages.welcome.copied': '已复制',
    'pages.welcome.nodeRequirement':
      '需要 Node.js 22+。手动启动转发器后，其它 MCP 客户端可直接使用下方的 URL。',
    'pages.welcome.mcpUrlTitle': 'MCP 客户端 URL（streamable HTTP）',
    'pages.welcome.mcpUrlDesc':
      '在 MCP 客户端（如 Claude Desktop、CherryStudio）中使用该 URL，并设置请求头 ',
    'pages.welcome.mcpUrlTip': '提示：也可以打开扩展弹窗点击「连接」，复制完整的客户端配置。',
    'pages.welcome.troubleshootingTitle': '故障排查',
    'pages.welcome.troubleshootingSummary': '用于检查单文件转发器，或手动运行。',
    'pages.welcome.diagnosticsTitle': '诊断命令',
    'pages.welcome.diagnosticsHelp':
      ' 列出全部选项。当 MCP 客户端以子进程方式启动转发器时（Claude Code、Cursor），使用 ',
    'pages.welcome.diagHelp': '帮助',
    'pages.welcome.diagStdio': 'Stdio 模式',
    'pages.welcome.openDocsButton': '打开故障排查文档',
    'pages.welcome.sentencePeriod': '。',

    'pages.install.title': '安装用户脚本 · 霁桥',
    'pages.install.heading': '安装用户脚本',
    'pages.install.loading': '正在读取脚本…',
    'pages.install.close': '关闭',
    'pages.install.retry': '重试',
    'pages.install.doneImported': '已导入「{name}」。',
    'pages.install.doneImportedEnabled': '已导入「{name}」并启用。',
    'pages.install.doneHint': '可以在侧边栏「用户脚本」中查看、编辑或停用。',
    'pages.install.doneButton': '完成',
    'pages.install.unnamedScript': '(未命名脚本)',
    'pages.install.matches': '匹配',
    'pages.install.runManually': '手动运行',
    'pages.install.excludes': '排除',
    'pages.install.requires': '依赖',
    'pages.install.resources': '资源',
    'pages.install.permissions': '权限',
    'pages.install.noGmPermissions': '无 GM 权限',
    'pages.install.sourceSummary': '查看源码（{count} 字符）',
    'pages.install.sourceTruncated': '…（仅显示前 {limit} 字符，安装仍使用完整内容）',
    'pages.install.enableAfterInstall': '安装后立即启用（默认需在侧边栏手动启用）',
    'pages.install.cancel': '取消',
    'pages.install.installing': '安装中…',
    'pages.install.install': '安装',
    'pages.install.errorMissingUrl': '缺少有效的 .user.js 地址。',
    'pages.install.errorNotFound': '脚本地址不存在（404），请检查链接是否正确。',
    'pages.install.errorForbidden':
      '没有权限下载该脚本。安装页不会携带站点登录凭据，请先在浏览器中打开该地址下载，再导入本地文件。',
    'pages.install.errorHttp': '下载脚本失败（HTTP {status}），请稍后重试。',
    'pages.install.errorTooLarge': '脚本超过 2MB 上限',
    'pages.install.errorNetwork': '下载脚本失败，请检查地址或网络后重试。',
    'pages.install.importFailed': '导入失败',
    'pages.install.warnNoMetadata':
      '没有找到 // ==UserScript== 元数据块；整段内容将作为脚本代码，默认仅手动运行。',
    'pages.install.warnUnknownRule': '无法识别的 @{kind} 规则：{value}',
    'pages.install.warnGrantUnsupported': '@grant {grant} 暂未实现，调用时会报错。',
    'pages.install.warnGrantNotGm': '@grant {grant} 不是 GM_* API，已忽略。',
    'pages.install.warnResourceMissingUrl': '@resource {name} 缺少 URL。',
    'pages.install.warnIgnoredKey': '@{key} 已忽略：本扩展不自动更新第三方脚本。',
    'pages.install.warnNoValidRule':
      '没有有效的 @match/@include 规则；脚本不会自动运行，只能在管理页手动运行。',
    'pages.install.warnMissingName': '缺少 @name，导入后请重命名。',

    'pages.responseViewer.title': '响应预览 · 霁桥',
    'pages.responseViewer.copy': '复制',
    'pages.responseViewer.copied': '已复制',
    'pages.responseViewer.copyFailed': '复制失败',
    'pages.responseViewer.headers': '响应头',
    'pages.responseViewer.source': '源码',
    'pages.responseViewer.rendered': '渲染',
    'pages.responseViewer.openNewTab': '新标签打开',
    'pages.responseViewer.truncatedChip': '已截断（仅前 2 MB）',
    'pages.responseViewer.hexTruncated': '…（仅显示前 64 KB）',
    'pages.responseViewer.emptyBody': '响应体为空。',
    'pages.responseViewer.nothingToDisplay': '没有可显示的响应。请在发包工作台发送请求。',
    'pages.responseViewer.noHeaders': '没有响应头。',
    'pages.responseViewer.setCookieNote':
      '（浏览器 fetch 不会暴露 Set-Cookie，因此这里看不到该响应头。）',
  },
  en: {
    'pages.welcome.title': 'ChromaBridge',
    'pages.welcome.subtitle': 'After installing the extension, this is the only step you need.',
    'pages.welcome.docsButton': 'Troubleshooting guide',
    'pages.welcome.bridgeTitle': 'Single-file bridge (zero install)',
    'pages.welcome.bridgeDesc':
      'Download a single ~2 MB .mjs file. No global npm install or native messaging host registration needed.',
    'pages.welcome.tokenHint':
      'Pass the pairing token via the CHROME_MCP_BRIDGE_TOKEN environment variable (--token is also supported), and enter the same value in the extension popup. Generate one with: ',
    'pages.welcome.downloadBridge': 'Download chromabridge-bridge.mjs',
    'pages.welcome.copy': 'Copy',
    'pages.welcome.copied': 'Copied',
    'pages.welcome.nodeRequirement':
      'Requires Node.js 22+. Once the bridge is started manually, other MCP clients can use the URL below directly.',
    'pages.welcome.mcpUrlTitle': 'MCP client URL (streamable HTTP)',
    'pages.welcome.mcpUrlDesc':
      'Use this URL in an MCP client (such as Claude Desktop or CherryStudio) and set the request header ',
    'pages.welcome.mcpUrlTip':
      'Tip: you can also open the extension popup and click "Connect" to copy the full client configuration.',
    'pages.welcome.troubleshootingTitle': 'Troubleshooting',
    'pages.welcome.troubleshootingSummary': 'Check the single-file bridge or run it manually.',
    'pages.welcome.diagnosticsTitle': 'Diagnostic commands',
    'pages.welcome.diagnosticsHelp':
      ' lists all options. When an MCP client starts the bridge as a subprocess (Claude Code, Cursor), use ',
    'pages.welcome.diagHelp': 'Help',
    'pages.welcome.diagStdio': 'Stdio mode',
    'pages.welcome.openDocsButton': 'Open troubleshooting guide',
    'pages.welcome.sentencePeriod': '.',

    'pages.install.title': 'Install User Script · ChromaBridge',
    'pages.install.heading': 'Install User Script',
    'pages.install.loading': 'Reading script…',
    'pages.install.close': 'Close',
    'pages.install.retry': 'Retry',
    'pages.install.doneImported': 'Imported “{name}”.',
    'pages.install.doneImportedEnabled': 'Imported “{name}” and enabled it.',
    'pages.install.doneHint': 'You can view, edit, or disable it in "User Scripts" in the sidebar.',
    'pages.install.doneButton': 'Done',
    'pages.install.unnamedScript': '(Unnamed script)',
    'pages.install.matches': 'Matches',
    'pages.install.runManually': 'Run manually',
    'pages.install.excludes': 'Excludes',
    'pages.install.requires': 'Requires',
    'pages.install.resources': 'Resources',
    'pages.install.permissions': 'Permissions',
    'pages.install.noGmPermissions': 'No GM permissions',
    'pages.install.sourceSummary': 'View source ({count} characters)',
    'pages.install.sourceTruncated':
      '… (showing only the first {limit} characters; installation still uses the full content)',
    'pages.install.enableAfterInstall':
      'Enable right after install (disabled by default; enable it manually in the sidebar)',
    'pages.install.cancel': 'Cancel',
    'pages.install.installing': 'Installing…',
    'pages.install.install': 'Install',
    'pages.install.errorMissingUrl': 'Missing a valid .user.js URL.',
    'pages.install.errorNotFound': 'Script URL not found (404). Check that the link is correct.',
    'pages.install.errorForbidden':
      'You do not have permission to download this script. The install page does not send site login credentials. Open the URL in your browser to download it first, then install from the local file.',
    'pages.install.errorHttp':
      'Failed to download the script (HTTP {status}). Please try again later.',
    'pages.install.errorTooLarge': 'Script exceeds the 2 MB limit.',
    'pages.install.errorNetwork':
      'Failed to download the script. Check the URL or network and try again.',
    'pages.install.importFailed': 'Import failed',
    'pages.install.warnNoMetadata':
      'No // ==UserScript== metadata block found; the whole text will be used as script code and defaults to manual-only.',
    'pages.install.warnUnknownRule': 'Unrecognized @{kind} rule: {value}',
    'pages.install.warnGrantUnsupported':
      '@grant {grant} is not implemented yet; calling it will throw.',
    'pages.install.warnGrantNotGm': '@grant {grant} is not a GM_* API and was ignored.',
    'pages.install.warnResourceMissingUrl': '@resource {name} is missing a URL.',
    'pages.install.warnIgnoredKey':
      '@{key} ignored: this extension does not auto-update third-party scripts.',
    'pages.install.warnNoValidRule':
      'No valid @match/@include rules; the script will not run automatically and can only be run manually from the manager page.',
    'pages.install.warnMissingName': 'Missing @name; rename the script after import.',

    'pages.responseViewer.title': 'Response Preview · ChromaBridge',
    'pages.responseViewer.copy': 'Copy',
    'pages.responseViewer.copied': 'Copied',
    'pages.responseViewer.copyFailed': 'Copy failed',
    'pages.responseViewer.headers': 'Headers',
    'pages.responseViewer.source': 'Source',
    'pages.responseViewer.rendered': 'Rendered',
    'pages.responseViewer.openNewTab': 'Open in new tab',
    'pages.responseViewer.truncatedChip': 'Truncated (first 2 MB only)',
    'pages.responseViewer.hexTruncated': '… (showing only the first 64 KB)',
    'pages.responseViewer.emptyBody': 'Response body is empty.',
    'pages.responseViewer.nothingToDisplay':
      'Nothing to display. Send a request from the request workbench.',
    'pages.responseViewer.noHeaders': 'No response headers.',
    'pages.responseViewer.setCookieNote':
      '(Browser fetch does not expose Set-Cookie, so this response header is not visible here.)',
  },
});
