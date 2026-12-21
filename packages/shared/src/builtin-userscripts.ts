/**
 * Built-in user scripts, authored as standalone `.user.js` files.
 *
 * Keeping the built-ins in the same format users import/export means the
 * manager can show their metadata, export them, and the parser can be tested
 * against real files instead of synthetic fixtures.
 */
import {
  COPY_UNLOCK_USER_SCRIPT_CODE,
  CSDN_USER_SCRIPT_CODE,
  type UserScript,
} from './userscripts';
import { parseUserScriptFile, userScriptFromParsedFile } from './userscript-file';

export const CSDN_USER_SCRIPT_FILE =
  `// ==UserScript==
// @name         CSDN 去广告与免登录
// @namespace    chrome-mcp-plus
// @version      1.0.0
// @description  隐藏 CSDN 的广告位、登录弹窗与全文限制，并从 passport 登录页跳回博客页
// @match        *://*.csdn.net/*
// @run-at       document-start
// @grant        none
// @noframes
// @chrome-mcp-plus-order 10
// ==/UserScript==

` +
  CSDN_USER_SCRIPT_CODE +
  '\n';

export const COPY_UNLOCK_USER_SCRIPT_FILE =
  `// ==UserScript==
// @name         网页复制限制解除
// @namespace    chrome-mcp-plus
// @version      1.0.0
// @description  解除网页的复制/选择限制，清理 copy 钩子与遮罩，并提供复制选中内容按钮
// @match        *://*/*
// @run-at       document-start
// @grant        none
// @noframes
// @chrome-mcp-plus-order 20
// ==/UserScript==

` +
  COPY_UNLOCK_USER_SCRIPT_CODE +
  '\n';

export interface BuiltinUserScriptFile {
  id: string;
  /** Stable manager id; the file itself is exported with its @name. */
  fileName: string;
  content: string;
}

export const BUILTIN_USER_SCRIPT_FILES: BuiltinUserScriptFile[] = [
  {
    id: 'builtin-csdn-clean',
    fileName: 'CSDN 去广告与免登录.user.js',
    content: CSDN_USER_SCRIPT_FILE,
  },
  {
    id: 'builtin-copy-unlock',
    fileName: '网页复制限制解除.user.js',
    content: COPY_UNLOCK_USER_SCRIPT_FILE,
  },
];

function buildBuiltin(file: BuiltinUserScriptFile): UserScript {
  const parsed = parseUserScriptFile(file.content);
  const script = userScriptFromParsedFile(parsed, {
    id: file.id,
    enabled: false,
    order: parsed.meta.order,
  });
  return { ...script, builtin: true, source: 'builtin', enabled: false };
}

export const DEFAULT_USER_SCRIPTS: UserScript[] = BUILTIN_USER_SCRIPT_FILES.map(buildBuiltin);
