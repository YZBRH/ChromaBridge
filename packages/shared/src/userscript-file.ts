/**
 * Tampermonkey/Greasemonkey-compatible userscript file format.
 *
 * A `.user.js` file is a metadata block followed by plain JavaScript:
 *
 *   // ==UserScript==
 *   // @name        Example
 *   // @match       https://example.com/*
 *   // @grant       GM_setValue
 *   // ==/UserScript==
 *   (function () { ... })();
 *
 * The parser never executes code. Unsupported metadata is reported as a
 * warning so the manager can surface it before a script is enabled.
 */
import {
  SUPPORTED_GM_APIS,
  canonicalGmGrantName,
  globToRegExp,
  includeRuleToRegExp,
  matchPatternToRegExp,
  parseMatchPatterns,
  type UserScript,
  type UserScriptRunAt,
} from './userscripts';

export interface UserScriptFileMetadata {
  name: string;
  namespace: string;
  version: string;
  description: string;
  author: string;
  homepage: string;
  matches: string[];
  includes: string[];
  excludes: string[];
  excludeMatches: string[];
  icon: string;
  runAt: UserScriptRunAt;
  grants: string[];
  connects: string[];
  requires: string[];
  resources: Array<{ name: string; url: string }>;
  allFrames: boolean;
  order: number;
  manual: boolean;
}

export interface ParsedUserScriptFile {
  meta: UserScriptFileMetadata;
  code: string;
  warnings: string[];
}

export interface UserScriptFileOptions {
  id: string;
  enabled?: boolean;
  order?: number;
}

const METADATA_RE = /\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/i;
const ENTRY_RE = /^\s*\/\/\s*@([A-Za-z0-9_-]+)(?::([A-Za-z][A-Za-z0-9_-]*))?(?:\s+(.*))?$/;

function normalizeRunAt(value: string): UserScriptRunAt {
  const v = value.trim().toLowerCase();
  if (v === 'document-start' || v === 'document_start') return 'document_start';
  if (v === 'document-end' || v === 'document_end') return 'document_end';
  if (v === 'document-idle' || v === 'document_idle') return 'document_idle';
  return 'document_idle';
}

/**
 * Parse a `.user.js` text into metadata + code. Missing metadata blocks are
 * tolerated: the whole text becomes the code and a warning is returned.
 */
function localeMatches(locale: string): boolean {
  const raw = (globalThis as any).navigator?.language;
  const current = typeof raw === 'string' ? raw.toLowerCase().replace('_', '-') : 'en';
  const wanted = locale.toLowerCase().replace('_', '-');
  return current === wanted || current.split('-')[0] === wanted.split('-')[0];
}

export function parseUserScriptFile(text: string): ParsedUserScriptFile {
  const source = String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  const warnings: string[] = [];
  const meta: UserScriptFileMetadata = {
    name: '',
    namespace: '',
    version: '',
    description: '',
    author: '',
    homepage: '',
    matches: [],
    includes: [],
    excludes: [],
    excludeMatches: [],
    icon: '',
    runAt: 'document_idle',
    grants: [],
    connects: [],
    requires: [],
    resources: [],
    allFrames: true, // Tampermonkey runs in all frames unless @noframes
    order: 100,
    manual: false,
  };

  const block = METADATA_RE.exec(source);
  let code = source;
  if (!block) {
    warnings.push('没有找到 // ==UserScript== 元数据块；整段内容将作为脚本代码，默认仅手动运行。');
    meta.manual = true;
  } else {
    code = source.slice(0, block.index) + source.slice(block.index + block[0].length);
    const header = block[1];
    for (const rawLine of header.split('\n')) {
      const entry = ENTRY_RE.exec(rawLine);
      if (!entry) continue;
      const key = entry[1].toLowerCase();
      const locale = entry[2] ? entry[2].toLowerCase() : '';
      const value = (entry[3] ?? '').trim();
      switch (key) {
        case 'name':
          if (!locale) meta.name = value;
          else if (localeMatches(locale)) meta.name = value;
          break;
        case 'namespace':
          meta.namespace = value;
          break;
        case 'version':
          meta.version = value;
          break;
        case 'description':
          if (!locale) meta.description = value;
          else if (localeMatches(locale)) meta.description = value;
          break;
        case 'author':
          meta.author = value;
          break;
        case 'homepage':
        case 'homepageurl':
          meta.homepage = value;
          break;
        case 'match':
          if (value) {
            if (value === '<all_urls>') {
              meta.matches.push('*://*/*');
            } else if (matchPatternToRegExp(value)) {
              meta.matches.push(value);
            } else {
              warnings.push(`无法识别的 @match 规则：${value}`);
            }
          }
          break;
        case 'include':
          if (value) {
            meta.includes.push(value);
            // Malformed regex-shaped rules must be surfaced, not silently
            // registered: matching later fails closed when it cannot compile.
            if (!includeRuleToRegExp(value)) {
              warnings.push(`无法识别的 @include 规则：${value}`);
            }
          }
          break;
        case 'exclude':
          if (value) {
            if (includeRuleToRegExp(value) || globToRegExp(value)) meta.excludes.push(value);
            else warnings.push(`无法识别的 @exclude 规则：${value}`);
          }
          break;
        case 'exclude-match':
          if (value) {
            if (matchPatternToRegExp(value) || globToRegExp(value)) meta.excludeMatches.push(value);
            else warnings.push(`无法识别的 @exclude-match 规则：${value}`);
          }
          break;
        case 'icon':
        case 'iconurl':
        case 'defaulticon':
          if (value && /^(https?:|data:)/i.test(value)) meta.icon = value;
          break;
        case 'run-at':
          meta.runAt = normalizeRunAt(value);
          break;
        case 'grant': {
          const grant = value.trim();
          if (!grant) break;
          if (grant === 'none') {
            meta.grants = [];
            break;
          }
          meta.grants.push(grant);
          // Native window APIs are available through the page itself; listing
          // them as grants is a Tampermonkey convention, not a missing API.
          if (
            grant === 'window.close' ||
            grant === 'window.focus' ||
            grant === 'window.onurlchange'
          ) {
            break;
          }
          // Tampermonkey 4.x also spells grants as GM.getValue / GM.xmlHttpRequest.
          const canonical = canonicalGmGrantName(grant);
          if (!SUPPORTED_GM_APIS.includes(canonical)) {
            if (grant.startsWith('GM_') || grant.startsWith('GM.')) {
              warnings.push(`@grant ${grant} 暂未实现，调用时会报错。`);
            } else {
              warnings.push(`@grant ${grant} 不是 GM_* API，已忽略。`);
            }
          }
          break;
        }
        case 'connect':
          if (value) meta.connects.push(value);
          break;
        case 'noframes':
          meta.allFrames = false;
          break;
        case 'require':
          if (value) meta.requires.push(value);
          break;
        case 'resource': {
          if (!value) break;
          const [name, ...rest] = value.split(/\s+/);
          const resourceUrl = rest.join(' ').trim();
          if (name && resourceUrl) meta.resources.push({ name, url: resourceUrl });
          else if (name) warnings.push(`@resource ${name} 缺少 URL。`);
          break;
        }
        case 'updateurl':
        case 'downloadurl':
          warnings.push(`@${key} 已忽略：本扩展不自动更新第三方脚本。`);
          break;
        case 'chrome-mcp-plus-order': {
          const order = Number(value);
          if (Number.isFinite(order)) meta.order = order;
          break;
        }
        case 'chrome-mcp-plus-manual':
          meta.manual = value === '' || value === 'true' || value === '1';
          break;
        default:
          // Unknown/irrelevant metadata (@icon, @license, ...) is ignored.
          break;
      }
    }
  }

  // Drop only blank lines left behind after removing the metadata block;
  // leading comments belong to the script and are preserved.
  const lines = code.split('\n');
  while (lines.length && lines[0].trim() === '') lines.shift();
  code = lines.join('\n').trim();
  // Fail-closed warning: a non-manual script whose match rules never compile
  // would be registered on all http(s) by older builds. Surface it now.
  if (block && !meta.manual) {
    const usable =
      meta.matches.length > 0 || meta.includes.some((rule) => includeRuleToRegExp(rule));
    if (!usable) {
      warnings.push('没有有效的 @match/@include 规则；脚本不会自动运行，只能在管理页手动运行。');
    }
  }
  if (!meta.name) {
    meta.name = '(未命名脚本)';
    warnings.push('缺少 @name，导入后请重命名。');
  }
  return { meta, code, warnings };
}

/** Build a UserScript from parsed file data. Imported scripts start disabled. */
export function userScriptFromParsedFile(
  parsed: ParsedUserScriptFile,
  options: UserScriptFileOptions,
): UserScript {
  const { meta, code } = parsed;
  // Only rules that actually compile make a script automatic; malformed
  // @include/@match entries must fail closed into manual mode.
  const hasRules =
    meta.matches.some((rule) => matchPatternToRegExp(rule) !== null) ||
    meta.includes.some((rule) => includeRuleToRegExp(rule) !== null);
  // An explicit chrome-mcp-plus manual marker wins over match rules: a manual
  // script may legitimately keep @include rules without becoming automatic.
  const matchType = meta.manual ? 'manual' : hasRules ? 'pattern' : 'manual';
  return {
    id: options.id,
    name: meta.name,
    enabled: options.enabled ?? false,
    order: Number.isFinite(options.order) ? (options.order as number) : meta.order,
    runAt: meta.runAt,
    matchType,
    matchValue: meta.matches.join('\n'),
    code,
    builtin: false,
    updatedAt: Date.now(),
    namespace: meta.namespace || undefined,
    version: meta.version || undefined,
    description: meta.description || undefined,
    author: meta.author || undefined,
    homepage: meta.homepage || undefined,
    includes: meta.includes.length ? meta.includes : undefined,
    excludes: meta.excludes.length ? meta.excludes : undefined,
    excludeMatches: meta.excludeMatches.length ? meta.excludeMatches : undefined,
    icon: meta.icon || undefined,
    grants: meta.grants.length ? meta.grants : undefined,
    connects: meta.connects.length ? meta.connects : undefined,
    requires: meta.requires.length ? meta.requires : undefined,
    resources: meta.resources.length ? meta.resources : undefined,
    allFrames: meta.allFrames,
    source: 'imported',
  };
}

function headerLine(key: string, value: string): string {
  return `// @${key.padEnd(12)} ${value}`.trimEnd();
}

/** Escape a literal string for use inside a `/.../i` @include rule. */
function escapeIncludeLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * Serialize a script into a self-contained `.user.js` file that Tampermonkey,
 * Violentmonkey and ChromaBridge can all read.
 */
export function serializeUserScriptFile(script: UserScript): string {
  const lines: string[] = ['// ==UserScript=='];
  lines.push(headerLine('name', script.name || 'Untitled'));
  // Never invent an identity namespace: a synthetic default makes unrelated
  // scripts share a namespace and can merge them on re-import.
  if (script.namespace) lines.push(headerLine('namespace', script.namespace));
  lines.push(headerLine('version', script.version || '1.0.0'));
  if (script.description) lines.push(headerLine('description', script.description));
  if (script.author) lines.push(headerLine('author', script.author));
  if (script.homepage) lines.push(headerLine('homepageURL', script.homepage));
  if (script.icon) lines.push(headerLine('icon', script.icon));

  const matches = script.matchType === 'pattern' ? parseMatchPatterns(script.matchValue) : [];
  for (const match of matches) lines.push(headerLine('match', match));
  if (script.matchType === 'contains' && script.matchValue.trim()) {
    // A literal substring may contain glob metacharacters (* ?). Emit it as a
    // regex include so export/import preserves the exact match semantics.
    lines.push(headerLine('include', `/${escapeIncludeLiteral(script.matchValue.trim())}/i`));
  } else if (script.matchType === 'regex' && script.matchValue.trim()) {
    lines.push(headerLine('include', `/${script.matchValue.trim()}/i`));
  }
  for (const include of script.includes ?? []) lines.push(headerLine('include', include));
  for (const exclude of script.excludes ?? []) lines.push(headerLine('exclude', exclude));
  for (const excludeMatch of script.excludeMatches ?? []) {
    lines.push(headerLine('exclude-match', excludeMatch));
  }
  // Always preserve the manual marker. A manual script may still carry
  // @include/@exclude rules; without the marker the re-imported script would
  // silently become automatic.
  if (script.matchType === 'manual') {
    lines.push(headerLine('chrome-mcp-plus-manual', 'true'));
  }

  lines.push(headerLine('run-at', script.runAt.replace(/_/g, '-')));
  const grants = (script.grants ?? []).filter((g) => g && g !== 'none');
  if (grants.length) {
    for (const grant of grants) lines.push(headerLine('grant', grant));
  } else {
    lines.push(headerLine('grant', 'none'));
  }
  for (const connect of script.connects ?? []) lines.push(headerLine('connect', connect));
  for (const requireUrl of script.requires ?? []) lines.push(headerLine('require', requireUrl));
  for (const resource of script.resources ?? []) {
    if (resource?.name && resource?.url)
      lines.push(headerLine('resource', `${resource.name} ${resource.url}`));
  }
  if (script.allFrames !== true) lines.push('// @noframes');
  lines.push(headerLine('chrome-mcp-plus-order', String(script.order)));
  lines.push('// ==/UserScript==');
  lines.push('');
  lines.push(script.code.replace(/\s+$/, ''));
  lines.push('');
  return lines.join('\n');
}

/** Suggested download filename for a script. */
export function userScriptFileName(script: UserScript): string {
  const base = (script.name || script.id)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  // Match the serialized header, which defaults a missing @version to 1.0.0.
  const version = String(script.version || '1.0.0')
    .trim()
    .replace(/^v/i, '');
  const suffix = version ? ` v${version.replace(/[\\/:*?"<>|]+/g, '_')}` : '';
  return `${base || 'user-script'}${suffix}.user.js`;
}
