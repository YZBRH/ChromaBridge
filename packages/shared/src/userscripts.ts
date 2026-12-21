/**
 * User scripts: ordered JS snippets injected into pages on matching URLs or
 * run manually from the manager page.
 *
 * Automatic ordering is ascending `order`; scripts with the same trigger run
 * in that order. Manual runs bypass URL conditions.
 */

import { createGmBridgeCrypto } from './gm-bridge-crypto';

export type UserScriptRunAt = 'document_start' | 'document_end' | 'document_idle';
export type UserScriptMatchType = 'pattern' | 'contains' | 'regex' | 'manual';
export type UserScriptSource = 'builtin' | 'user' | 'imported';

export interface UserScript {
  id: string;
  name: string;
  enabled: boolean;
  /** Ascending priority; lower runs first when triggers coincide. */
  order: number;
  runAt: UserScriptRunAt;
  matchType: UserScriptMatchType;
  /** Match patterns (comma/newline separated), URL substring, or regex. */
  matchValue: string;
  code: string;
  builtin?: boolean;
  updatedAt?: number;

  // ---- Userscript-file metadata (Tampermonkey/Greasemonkey compatible) ----
  /** @namespace */
  namespace?: string;
  /** @version */
  version?: string;
  /** @description */
  description?: string;
  /** @author */
  author?: string;
  /** @homepageURL */
  homepage?: string;
  /** @include rules (glob or /regex/) in addition to @match patterns. */
  includes?: string[];
  /** @exclude rules (glob, /regex/ or Chrome match pattern). */
  excludes?: string[];
  /** @grant names. Empty/undefined means no GM APIs. */
  grants?: string[];
  /** @connect hosts for GM_xmlhttpRequest. '*' and 'self' supported. */
  connects?: string[];
  /** @require URLs executed before the script. */
  requires?: string[];
  /** @resource name/URL pairs exposed via GM_getResourceText/URL. */
  resources?: Array<{ name: string; url: string }>;
  /** @exclude-match Chrome match patterns (Tampermonkey). */
  excludeMatches?: string[];
  /** @icon / @iconURL shown in the script list. */
  icon?: string;
  /** Run in all frames (Tampermonkey default; @noframes sets this to false). */
  allFrames?: boolean;
  /** Where the script came from; imported scripts are disabled by default. */
  source?: UserScriptSource;
  /**
   * The imported file had no real @name. Dedupe then keys on a code
   * fingerprint so unrelated headerless imports do not overwrite each other.
   */
  unnamedImport?: boolean;
}

/** Subset of an element marker needed to generate a user script. */
export interface MarkerScriptSource {
  id: string;
  name: string;
  url: string;
  origin: string;
  host: string;
  path: string;
  matchType: 'exact' | 'prefix' | 'host';
  selector: string;
  selectorType?: 'css' | 'xpath';
  scriptAction?: 'hide' | 'remove' | 'click' | 'text';
  scriptValue?: string;
  /** Marker was created in list mode: act on every match instead of the first. */
  listMode?: boolean;
}

/** Build the user script that implements a marker's action, or null when unset. */
export function buildUserScriptFromMarker(marker: MarkerScriptSource): UserScript | null {
  const action = marker.scriptAction;
  if (!action) return null;

  const selector = JSON.stringify(marker.selector);
  const isXPath = marker.selectorType === 'xpath' ? 'true' : 'false';
  const value = JSON.stringify(marker.scriptValue ?? '');
  const markerId = JSON.stringify(marker.id);
  const listMode = marker.listMode === true ? 'true' : 'false';
  const code = `(() => {
  /* Per-document guard: a marker script can be injected twice (auto + manual
     run or a duplicate registration). Without it a click action fires twice. */
  const RUN_KEY = '__cmp_us_marker_runs__';
  const MARKER_ID = ${markerId};
  const runs = (window[RUN_KEY] = window[RUN_KEY] || Object.create(null));
  if (runs[MARKER_ID]) return;
  runs[MARKER_ID] = true;
  const SELECTOR = ${selector};
  const IS_XPATH = ${isXPath};
  const ACTION = ${JSON.stringify(action)};
  const VALUE = ${value};
  const LIST_MODE = ${listMode};
  const clicked = new WeakSet();
  let single = null;
  const pick = () => {
    if (IS_XPATH) {
      const out = [];
      try {
        const snap = document.evaluate(SELECTOR, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        for (let i = 0; i < snap.snapshotLength; i++) out.push(snap.snapshotItem(i));
      } catch (e) {}
      return out;
    }
    try { return Array.from(document.querySelectorAll(SELECTOR)); } catch (e) { return []; }
  };
  const applyTo = (el) => {
    if (!el || !(el instanceof Element)) return;
    if (ACTION === 'hide') {
      el.style.setProperty('display', 'none', 'important');
    } else if (ACTION === 'remove') {
      el.remove();
    } else if (ACTION === 'click') {
      if (!clicked.has(el)) { clicked.add(el); el.click(); }
    } else if (ACTION === 'text') {
      // Form controls expose their editable state via .value, not textContent.
      const tag = el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (el.value !== VALUE) {
          el.value = VALUE;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      } else if (el.textContent !== VALUE) {
        el.textContent = VALUE;
      }
    }
  };
  const apply = () => {
    if (!LIST_MODE) {
      // Single-match mode targets the first element once. If that element is
      // removed, do not retarget the next candidate (that would cascade).
      if (single && !single.isConnected) return;
      if (!single) single = pick().find((el) => el && el instanceof Element) || null;
      if (single) applyTo(single);
      return;
    }
    for (const el of pick()) applyTo(el);
  };
  apply();
  if (document.documentElement) {
    new MutationObserver(apply).observe(document.documentElement, { childList: true, subtree: true });
  }
  setInterval(apply, 2000);
})();`;

  const matchType: UserScriptMatchType = marker.matchType === 'host' ? 'pattern' : 'contains';
  const matchValue =
    marker.matchType === 'host'
      ? `*://${marker.host}/*`
      : marker.matchType === 'exact'
        ? marker.url
        : marker.origin + marker.path;

  return {
    id: `marker-${marker.id}`,
    name: `标注: ${marker.name}`,
    enabled: true,
    order: 100,
    runAt: 'document_idle',
    matchType,
    matchValue,
    code,
  };
}

export function sortUserScripts(scripts: UserScript[]): UserScript[] {
  return [...scripts].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

/** Split a matchValue into Chrome match patterns. */
export function parseMatchPatterns(value: string): string[] {
  return String(value ?? '')
    .split(/[\n,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Convert a Chrome match pattern (scheme/host/path with *) to a RegExp. */
export function matchPatternToRegExp(pattern: string): RegExp | null {
  const trimmed = pattern.trim();
  if (!trimmed) return null;
  const match = /^(\*|https?|file):\/\/([^/]*)(\/.*)?$/.exec(trimmed);
  if (!match) return null;
  const [, scheme, host, path = '/'] = match;

  const schemeRe = scheme === '*' ? 'https?' : escapeRegExp(scheme);
  let hostRe: string;
  if (host === '*') {
    hostRe = '[^/]+';
  } else if (host.startsWith('*.')) {
    const base = escapeRegExp(host.slice(2));
    hostRe = `(?:[^/]+\\.)?${base}`;
  } else if (host.includes('*')) {
    // Tampermonkey allows wildcards anywhere in the host, e.g. *iwara*.
    hostRe = escapeRegExp(host).replace(/\\\*/g, '.*');
  } else {
    hostRe = escapeRegExp(host);
  }
  // Chrome match patterns have no port component. Treat an omitted port as a
  // wildcard so host rules (including element markers) keep matching on
  // non-default ports such as :8080/:8443. A literal host that already names a
  // port keeps that exact port.
  if (scheme !== 'file' && host !== '*' && !host.includes(':')) {
    hostRe += '(?::\\d+)?';
  }
  const pathRe = escapeRegExp(path).replace(/\\\*/g, '.*');
  try {
    return new RegExp(`^${schemeRe}://${hostRe}${pathRe}$`, 'i');
  } catch {
    return null;
  }
}

/** GM APIs supported by the compatibility bridge (others are reported at import). */
export const SUPPORTED_GM_APIS: readonly string[] = [
  'GM_getValue',
  'GM_setValue',
  'GM_deleteValue',
  'GM_listValues',
  'GM_getValues',
  'GM_setValues',
  'GM_deleteValues',
  'GM_addValueChangeListener',
  'GM_removeValueChangeListener',
  'GM_getResourceText',
  'GM_getResourceURL',
  'GM_cookie',
  'GM_getTab',
  'GM_saveTab',
  'GM_getTabs',
  'GM_webRequest',
  'GM_download',
  'GM_addStyle',
  'GM_addElement',
  'GM_xmlhttpRequest',
  'GM_openInTab',
  'GM_notification',
  'GM_setClipboard',
  'GM_registerMenuCommand',
  'GM_unregisterMenuCommand',
  'GM_info',
  'GM_log',
  'unsafeWindow',
];

/** Normalize a Tampermonkey `@grant` to its canonical GM_* name. */
export function canonicalGmGrantName(grant: string): string {
  const trimmed = String(grant ?? '').trim();
  if (!trimmed) return '';
  // Tampermonkey 4.x spells grants as GM.getValue / GM.xmlHttpRequest.
  return trimmed.startsWith('GM.') ? `GM_${trimmed.slice(3)}` : trimmed;
}

/** Canonical, de-duplicated grants declared by a script (no `none`). */
export function canonicalGmGrants(script: UserScript): string[] {
  return [
    ...new Set(
      (script.grants ?? []).map(canonicalGmGrantName).filter((grant) => grant && grant !== 'none'),
    ),
  ];
}

/** True when the script declared at least one of the canonical grants. */
export function userScriptHasGmGrant(script: UserScript, ...grants: string[]): boolean {
  const declared = new Set(canonicalGmGrants(script));
  return grants.some((grant) => declared.has(canonicalGmGrantName(grant)));
}

/** True when the script asks for at least one GM API. */
export function userScriptUsesGm(script: UserScript): boolean {
  return canonicalGmGrants(script).length > 0;
}

/** Convert a Tampermonkey-style @include glob into a RegExp. */
export function globToRegExp(glob: string): RegExp | null {
  const trimmed = glob.trim();
  if (!trimmed) return null;
  let source = '';
  for (const ch of trimmed) {
    if (ch === '*') source += '.*';
    else if (ch === '?') source += '.';
    else source += escapeRegExp(ch);
  }
  try {
    return new RegExp(`^${source}$`, 'i');
  } catch {
    return null;
  }
}

/** Compile one @include/@exclude rule: /regex/, Chrome match pattern, or glob. */
export function includeRuleToRegExp(rule: string): RegExp | null {
  const trimmed = rule.trim();
  if (!trimmed) return null;
  const literal = /^\/(.+)\/([a-z]*)$/.exec(trimmed);
  if (literal) {
    try {
      return new RegExp(literal[1], literal[2] || 'i');
    } catch {
      // A rule shaped like /regex/ that does not compile is malformed; do not
      // silently reinterpret it as a glob (which would make it "usable" and
      // could fail open).
      return null;
    }
  }
  if (/^(\*|https?|file):\/\//.test(trimmed)) {
    const pattern = matchPatternToRegExp(trimmed);
    if (pattern) return pattern;
  }
  return globToRegExp(trimmed);
}

/**
 * Chrome's registerContentScripts only accepts its own match-pattern grammar:
 * wildcards are allowed as the whole host or as a leading `*.`, and ports are
 * not part of a match pattern. Tampermonkey host wildcards (for example
 * *://*iwara* and a path) must fall back to a broad registration and be
 * filtered by the runtime wrapper.
 */
function isChromeMatchPattern(rule: string): boolean {
  const trimmed = rule.trim();
  const match = /^(\*|https?|file):\/\/([^/]*)(\/.*)$/.exec(trimmed);
  if (!match) return false;
  const [, scheme, host] = match;
  if (scheme === 'file') return host === '';
  if (!host) return false;
  if (host === '*') return true;
  if (host.includes(':')) return false;
  if (host.includes('*')) {
    if (!host.startsWith('*.')) return false;
    const base = host.slice(2);
    return !!base && !base.includes('*');
  }
  return /^[A-Za-z0-9.-]+$/.test(host);
}

interface ScriptMatchRules {
  /** Rules that must match at least once (empty = no include restriction). */
  include: RegExp[];
  /** Rules that must not match. */
  exclude: RegExp[];
}

function compileScriptMatchRules(script: UserScript): ScriptMatchRules {
  const include: RegExp[] = [];
  const exclude: RegExp[] = [];
  if (script.matchType === 'contains' && script.matchValue.trim()) {
    include.push(new RegExp(escapeRegExp(script.matchValue.trim()), 'i'));
  } else if (script.matchType === 'regex' && script.matchValue.trim()) {
    try {
      include.push(new RegExp(script.matchValue, 'i'));
    } catch {
      // Invalid regex in the editor; the script simply never matches.
    }
  } else if (script.matchType === 'pattern') {
    for (const pattern of parseMatchPatterns(script.matchValue)) {
      const re = matchPatternToRegExp(pattern);
      if (re) include.push(re);
    }
  }
  for (const rule of script.includes ?? []) {
    const re = includeRuleToRegExp(rule);
    if (re) include.push(re);
  }
  for (const rule of script.excludes ?? []) {
    const re = includeRuleToRegExp(rule);
    if (re) exclude.push(re);
  }
  for (const rule of script.excludeMatches ?? []) {
    const re = includeRuleToRegExp(rule);
    if (re) exclude.push(re);
  }
  return { include, exclude };
}

/** True when the script has at least one include rule that actually compiles. */
export function userScriptHasUsableInclude(script: UserScript): boolean {
  if (script.matchType === 'manual') return false;
  return compileScriptMatchRules(script).include.length > 0;
}

/** Human-readable warnings for match rules that can never run (fail-closed). */
export function userScriptMatchWarnings(script: UserScript): string[] {
  if (script.matchType === 'manual') return [];
  if (userScriptHasUsableInclude(script)) return [];
  return ['触发条件无效：没有可用的 @match/@include 规则，脚本不会自动运行（已按失败关闭处理）。'];
}

/**
 * Plain regex rule data the relay can test against a frame URL without eval.
 * Used to drop value-change broadcasts in frames where the script cannot run.
 */
export function userScriptMatchRuleData(script: UserScript): {
  include: Array<[string, string]>;
  exclude: Array<[string, string]>;
} {
  const rules = compileScriptMatchRules(script);
  const pair = (list: RegExp[]): Array<[string, string]> =>
    list.map((re) => [re.source, re.flags.replace('g', '')]);
  return { include: pair(rules.include), exclude: pair(rules.exclude) };
}

export function userScriptMatchesUrl(script: UserScript, url: string): boolean {
  if (!script.enabled || script.matchType === 'manual') return false;
  if (!url) return false;
  const rules = compileScriptMatchRules(script);
  if (rules.exclude.some((re) => re.test(url))) return false;
  if (rules.include.length === 0) return false;
  return rules.include.some((re) => re.test(url));
}

/** Chrome match patterns used when registering automatic scripts. */
export function userScriptRegistrationPatterns(script: UserScript): string[] {
  if (script.matchType === 'manual') return [];
  // Fail closed: a non-manual script with no usable include rule must never be
  // registered on all http(s) URLs. The wrapper also injects an unconditional
  // guard for this case, so even a stale broad registration cannot run.
  if (!userScriptHasUsableInclude(script)) return [];
  const patterns: string[] = [];
  let broad = false;
  if (script.matchType === 'pattern') {
    for (const pattern of parseMatchPatterns(script.matchValue)) {
      if (isChromeMatchPattern(pattern)) patterns.push(pattern);
      else broad = true;
    }
  } else if (script.matchType === 'contains' || script.matchType === 'regex') {
    // Evaluated by the wrapper at runtime.
    broad = true;
  }
  for (const rule of script.includes ?? []) {
    if (isChromeMatchPattern(rule)) patterns.push(rule);
    else broad = true;
  }
  // Exclude rules are enforced by the wrapper, never by registration.
  if (broad || patterns.length === 0) return ['http://*/*', 'https://*/*'];
  return [...new Set(patterns)];
}

/** The condition expression used by the wrapper to enforce @match/@include/@exclude. */
export function userScriptConditionExpression(script: UserScript): string | null {
  const rules = compileScriptMatchRules(script);
  // No usable include rule: fail closed instead of letting the script run on
  // every page when enforceUrl is on.
  if (rules.include.length === 0) return 'false';
  const describe = (list: RegExp[]) =>
    JSON.stringify(list.map((re) => [re.source, re.flags.replace('g', '')]));
  return (
    `(function(){var R=${describe(rules.include)},X=${describe(rules.exclude)},u=location.href;` +
    `var t=function(r){try{return new RegExp(r[0],r[1]).test(u)}catch(e){return false}};` +
    `if(R.length&&!R.some(t))return false;` +
    `if(X.some(t))return false;return true})()`
  );
}

/** Inline helper that shows a non-blocking toast in the page's top-right corner. */
const USER_SCRIPT_TOAST_HELPER = `const __cmpUsToast = (name, ok) => {
  try {
    const HOST_ID = '__cmp_us_toast_host__';
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>.s{display:flex;flex-direction:column;gap:8px;align-items:flex-end}.t{max-width:320px;padding:8px 12px;border-radius:10px;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#fff;background:rgba(17,24,39,.92);box-shadow:0 8px 24px rgba(0,0,0,.2);opacity:0;transform:translateY(-6px);transition:opacity .18s ease,transform .18s ease}.t.e{background:rgba(153,27,27,.95)}</style><div class="s"></div>';
      (document.documentElement || document.body).appendChild(host);
      host.__cmpRoot = root;
    }
    const stack = host.__cmpRoot.querySelector('.s');
    const el = document.createElement('div');
    el.className = ok ? 't' : 't e';
    el.textContent = '用户脚本「' + name + '」' + (ok ? '已匹配并完成执行' : '执行失败');
    stack.appendChild(el);
    requestAnimationFrame(() => { el.style.opacity = '1'; el.style.transform = 'translateY(0)'; });
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(() => { el.remove(); if (!stack.childElementCount) host.remove(); }, 220);
    }, 2600);
  } catch (e) {}
};`;

/** Wrap user code so errors are reported, URL conditions are enforced, and a toast confirms execution. */
export interface WrapUserScriptOptions {
  /** Suppress the top-right completion toast (user scripts manager "静默执行"). */
  silent?: boolean;
  /** Manual runs bypass @match/@include/@exclude (default true). */
  enforceUrl?: boolean;
  /** Shared secret for the GM bridge (relay content script). */
  bridgeToken?: string;
  /** Extension version reported by GM_info. */
  extensionVersion?: string;
  /** Already-fetched @require sources, executed before the user code. */
  requiresCode?: string[];
  /** Already-fetched @resource payloads keyed by resource name. */
  resources?: Record<string, { url: string; mime: string; base64: string }>;
}

/** Reconstruct the metadata block for GM_info.scriptMetaStr. */
function buildScriptMetaBlock(script: UserScript): string {
  const lines = ['// ==UserScript=='];
  const push = (key: string, value: string) => {
    if (value) lines.push(`// @${key.padEnd(12)} ${value}`.trimEnd());
  };
  push('name', script.name);
  push('namespace', script.namespace ?? '');
  push('version', script.version ?? '');
  push('description', script.description ?? '');
  push('author', script.author ?? '');
  push('homepageURL', script.homepage ?? '');
  push('icon', script.icon ?? '');
  if (script.matchType === 'pattern') {
    for (const pattern of parseMatchPatterns(script.matchValue)) push('match', pattern);
  } else if (script.matchType === 'contains' && script.matchValue.trim()) {
    push('include', `*${script.matchValue.trim()}*`);
  } else if (script.matchType === 'regex' && script.matchValue.trim()) {
    push('include', `/${script.matchValue.trim()}/i`);
  }
  for (const rule of script.includes ?? []) push('include', rule);
  for (const rule of script.excludes ?? []) push('exclude', rule);
  for (const rule of script.excludeMatches ?? []) push('exclude-match', rule);
  push('run-at', script.runAt.replace(/_/g, '-'));
  const grants = (script.grants ?? []).filter((grant) => grant && grant !== 'none');
  if (grants.length) for (const grant of grants) push('grant', grant);
  else push('grant', 'none');
  for (const host of script.connects ?? []) push('connect', host);
  for (const url of script.requires ?? []) push('require', url);
  for (const resource of script.resources ?? []) {
    if (resource?.name && resource?.url) push('resource', `${resource.name} ${resource.url}`);
  }
  if (script.allFrames !== true) lines.push('// @noframes');
  lines.push('// ==/UserScript==');
  return lines.join('\n');
}

/**
 * GM_* compatibility shim injected before user code.
 *
 * The shim runs in the page's MAIN world. window.postMessage carries only a
 * non-secret bootstrap handshake (a per-execution random challenge); the relay
 * content script answers with a private MessagePort and every GM
 * request/reply/event travels on that port as HMAC-SHA-256 encrypt-then-MAC
 * frames keyed by a per-execution secret the page never sees.
 * A page that captures the transferred port therefore observes ciphertext only
 * and cannot forge or replay frames.
 *
 * GM functions stay inside this closure and are never written to `window`, so
 * page scripts cannot call them directly. Storage is loaded once before the
 * script runs so GM_getValue keeps Tampermonkey's synchronous semantics.
 */
export function buildGmShimCode(
  script: UserScript,
  options: {
    bridgeToken?: string;
    extensionVersion?: string;
    resources?: Record<string, { url: string; mime: string; base64: string }>;
  } = {},
): string {
  const token = JSON.stringify(options.bridgeToken ?? '');
  const scriptId = JSON.stringify(script.id);
  const extVersion = JSON.stringify(options.extensionVersion ?? '');
  const canonicalGrants = canonicalGmGrants(script);
  const grants = JSON.stringify(canonicalGrants);
  const resources = JSON.stringify(options.resources ?? {});
  const scriptMetaStr = buildScriptMetaBlock(script);
  const info = JSON.stringify({
    script: {
      name: script.name,
      namespace: script.namespace ?? '',
      version: script.version ?? '',
      description: script.description ?? '',
      author: script.author ?? '',
      homepage: script.homepage ?? '',
      icon: script.icon ?? '',
      include: [...(script.includes ?? [])],
      exclude: [...(script.excludes ?? [])],
      excludeMatch: [...(script.excludeMatches ?? [])],
      match: parseMatchPatterns(script.matchValue),
      grant: [...(script.grants ?? [])],
      connect: [...(script.connects ?? [])],
      require: [...(script.requires ?? [])],
      resource: (script.resources ?? []).map((resource) => resource.name),
      'run-at': script.runAt.replace(/_/g, '-'),
      noframes: script.allFrames !== true,
    },
    // Compatibility identity: many userscripts (e.g. Iwara Download Tool) reject
    // unknown managers outright. The bridge implements the Tampermonkey surface.
    scriptHandler: 'Tampermonkey',
    scriptHandlerVersion: options.extensionVersion ?? '',
    scriptWillUpdate: false,
    scriptMetaStr,
    downloadMode: 'browser',
    version: options.extensionVersion ?? '',
  });
  return `/* ChromaBridge GM bridge */
const __cmpUsGrants = ${grants};
const __cmpUsResources = ${resources};
const __cmpUsGmHas = (n) => __cmpUsGrants.indexOf(n) >= 0;
const __cmpUsRequire = (n) => {
  if (!__cmpUsGmHas(n)) throw new Error('GM API ' + n + ' 需要先声明 @grant ' + n);
};
// Self-contained HMAC-SHA-256 / SHA-256 implementation shared with the relay.
// It runs on plain-http pages too, where crypto.subtle is unavailable.
const __cmpUsCrypto = (${createGmBridgeCrypto.toString()})();
// One UUID per script execution. Every request, reply and event carries it so
// two shims of the same script in one page cannot cross-talk.
const __cmpUsInstanceId =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
const __cmpUsGm = (() => {
  // The bridge token never leaves this closure. window.postMessage carries only
  // the non-secret connect signal and the relay's random per-execution
  // challenge; every payload on the port is encrypted with a key derived from
  // the token and a relay-generated per-execution secret.
  const TOKEN = ${token};
  const SCRIPT_ID = ${scriptId};
  const INSTANCE_ID = __cmpUsInstanceId;
  const CONNECT_FLAG = '__cmpUsBridgeConnect';
  const BOOTSTRAP_FLAG = '__cmpUsBridgeBootstrap';
  const CONNECT_RETRY_MS = 200;
  const CONNECT_TIMEOUT_MS = 3000;
  const pending = new Map();
  let seq = 0;
  let port = null;
  let connecting = null;
  let eventHandler = null;
  let commandHandler = null;
  let readyHandler = null;
  // 'idle' → 'auth' (port accepted, hello sent) → 'ready' (channel key set).
  let phase = 'idle';
  let authEncKey = null;
  let authMacKey = null;
  let encKey = null;
  let macKey = null;
  let sendSeq = 0;
  let recvSeq = 0;

  const resetChannel = () => {
    phase = 'idle';
    authEncKey = null;
    authMacKey = null;
    encKey = null;
    macKey = null;
    sendSeq = 0;
    recvSeq = 0;
  };
  const sendFrame = (payload) => {
    if (!port || phase !== 'ready' || !encKey || !macKey) {
      throw new Error('GM bridge not ready');
    }
    port.postMessage(__cmpUsCrypto.seal(encKey, macKey, 'c2s', ++sendSeq, payload));
  };
  const rejectPending = (reason) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    pending.clear();
  };
  const teardown = (reason) => {
    const active = port;
    port = null;
    connecting = null;
    readyHandler = null;
    resetChannel();
    if (active) {
      try { active.onmessage = null; } catch (e) {}
      try { active.onmessageerror = null; } catch (e) {}
      try { active.close(); } catch (e) {}
    }
    rejectPending(reason || 'GM bridge disconnected');
  };
  const handlePortMessage = (event) => {
    const frame = event && event.data;
    if (!frame || typeof frame !== 'object') return;
    if (phase !== 'ready') {
      if (phase !== 'auth' || !authEncKey || !authMacKey) return;
      let opened;
      try {
        opened = __cmpUsCrypto.open(authEncKey, authMacKey, 's2c', 1, frame);
      } catch (error) {
        teardown('GM bridge handshake failed');
        return;
      }
      if (!opened || opened.t !== 'ready' || typeof opened.key !== 'string') {
        teardown('GM bridge handshake failed');
        return;
      }
      try {
        const channelKey = __cmpUsCrypto.unb64(opened.key);
        encKey = __cmpUsCrypto.deriveSubkey(channelKey, 'enc');
        macKey = __cmpUsCrypto.deriveSubkey(channelKey, 'mac');
      } catch (error) {
        teardown('GM bridge handshake failed');
        return;
      }
      phase = 'ready';
      sendSeq = 0;
      recvSeq = 0;
      const onReady = readyHandler;
      readyHandler = null;
      if (onReady) onReady();
      return;
    }
    let data;
    try {
      data = __cmpUsCrypto.open(encKey, macKey, 's2c', recvSeq + 1, frame);
    } catch (error) {
      teardown('GM bridge authentication failed');
      return;
    }
    recvSeq += 1;
    if (data.t === 'res') {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      clearTimeout(entry.timer);
      if (data.ok) entry.resolve(data.value);
      else entry.reject(new Error(data.error || 'GM bridge error'));
      return;
    }
    if (data.t === 'event') {
      if (data.scriptId !== SCRIPT_ID) return;
      if (eventHandler) {
        try { eventHandler(data); } catch (error) { console.error('[GM] event handler failed', error); }
      }
      return;
    }
    if (data.t === 'command') {
      if (data.scriptId !== SCRIPT_ID) return;
      if (data.instanceId && data.instanceId !== INSTANCE_ID) return;
      let handled = false;
      if (commandHandler) {
        try { handled = commandHandler(String(data.id)) === true; }
        catch (error) { console.error('[GM] menu command failed', error); }
      }
      if (handled) {
        try { sendFrame({ t: 'ack', id: String(data.id) }); } catch (e) {}
      }
    }
  };
  const connect = () => {
    if (phase === 'ready' && port) return Promise.resolve(port);
    if (connecting) return connecting;
    connecting = new Promise((resolve, reject) => {
      let settled = false;
      let accepted = false;
      let retry = null;
      let timeout = null;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        readyHandler = null;
        clearInterval(retry);
        clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        if (error) {
          // Drop any half-open (possibly page-supplied) port so the next call
          // can bootstrap a fresh channel from the real relay.
          teardown('GM bridge connect failed');
          connecting = null;
          reject(error);
        } else {
          resolve(port);
        }
      };
      const onMessage = (event) => {
        if (event.source !== window) return;
        if (accepted) return;
        const data = event.data;
        if (!data || data[BOOTSTRAP_FLAG] !== true) return;
        if (data.instanceId !== INSTANCE_ID) return;
        // Malformed bootstraps (no challenge) are ignored; keep waiting for
        // the relay's real one instead of letting a page race the handshake.
        const challenge = typeof data.challenge === 'string' ? data.challenge : '';
        if (!challenge) return;
        const candidate = event.ports && event.ports[0];
        if (!candidate) return;
        accepted = true;
        clearInterval(retry);
        port = candidate;
        phase = 'auth';
        try {
          const authKey = __cmpUsCrypto.deriveAuthKey(TOKEN, challenge, INSTANCE_ID);
          authEncKey = __cmpUsCrypto.deriveSubkey(authKey, 'enc');
          authMacKey = __cmpUsCrypto.deriveSubkey(authKey, 'mac');
        } catch (error) {
          teardown('GM bridge auth failed');
          finish(error);
          return;
        }
        port.onmessage = handlePortMessage;
        port.onmessageerror = () => teardown('GM bridge message error');
        try { port.start(); } catch (e) {}
        try {
          // Hello proves possession of the bridge token to the relay: the MAC
          // is keyed by token + the relay's challenge. The token itself never
          // crosses the port.
          port.postMessage(
            __cmpUsCrypto.seal(authEncKey, authMacKey, 'c2s', 1, {
              t: 'hello',
              scriptId: SCRIPT_ID,
              instanceId: INSTANCE_ID,
            }),
          );
        } catch (error) {
          teardown('GM bridge auth failed');
          finish(error);
          return;
        }
        // Resolve only after the relay wraps the per-execution channel key in
        // an authenticated reply; requests sent before that would be dropped.
        readyHandler = () => finish(null);
      };
      const ask = () => {
        try {
          // Non-secret reconnect signal: the relay answers by transferring a
          // fresh private port plus a random challenge. Bounded retries cover
          // the document_start race between this shim and the relay.
          window.postMessage({ [CONNECT_FLAG]: true, instanceId: INSTANCE_ID }, '*');
        } catch (e) {}
      };
      window.addEventListener('message', onMessage);
      ask();
      retry = setInterval(ask, CONNECT_RETRY_MS);
      timeout = setTimeout(
        () => finish(new Error('GM bridge timeout: relay unavailable (is ChromaBridge enabled on this page?)')),
        CONNECT_TIMEOUT_MS,
      );
    });
    return connecting;
  };
  const call = (op, args, timeoutMs) =>
    connect().then(
      () =>
        new Promise((resolve, reject) => {
          const id = ++seq;
          const timer = setTimeout(() => {
            if (!pending.delete(id)) return;
            reject(new Error('GM bridge timeout: ' + op + ' (is ChromaBridge enabled on this page?)'));
          }, timeoutMs || 5000);
          pending.set(id, { resolve, reject, timer });
          try {
            sendFrame({ t: 'req', id, op, args });
          } catch (error) {
            clearTimeout(timer);
            pending.delete(id);
            teardown('GM bridge port closed');
            reject(error);
          }
        }),
    );
  return {
    call,
    connect,
    instanceId: INSTANCE_ID,
    get connected() {
      return phase === 'ready';
    },
    setEventHandler(fn) {
      eventHandler = typeof fn === 'function' ? fn : null;
    },
    setCommandHandler(fn) {
      commandHandler = typeof fn === 'function' ? fn : null;
    },
    close(reason) {
      teardown(reason);
    },
  };
})();
let __cmpUsStore = null;
async function __cmpUsGmInit() {
  // The relay content script and the user script can both start at
  // document_start; the shim retries its bootstrap handshake for a short
  // window so the first API call is not lost.
  try {
    await __cmpUsGm.connect();
  } catch (error) {
    console.warn('[GM] bridge unavailable', error);
  }
  const needsStore =
    __cmpUsGmHas('GM_getValue') ||
    __cmpUsGmHas('GM_setValue') ||
    __cmpUsGmHas('GM_deleteValue') ||
    __cmpUsGmHas('GM_listValues') ||
    __cmpUsGmHas('GM_getValues') ||
    __cmpUsGmHas('GM_setValues') ||
    __cmpUsGmHas('GM_deleteValues');
  if (!needsStore || !__cmpUsGm.connected) return;
  try {
    __cmpUsStore = (await __cmpUsGm.call('storage.list', {})) || {};
  } catch (error) {
    console.warn('[GM] storage unavailable', error);
    __cmpUsStore = {};
  }
}
const GM_getValue = (key, fallback) => {
  __cmpUsRequire('GM_getValue');
  const k = String(key);
  return __cmpUsStore && Object.prototype.hasOwnProperty.call(__cmpUsStore, k)
    ? __cmpUsStore[k]
    : fallback;
};
const GM_setValue = (key, value) => {
  __cmpUsRequire('GM_setValue');
  const k = String(key);
  __cmpUsStore = Object.assign({}, __cmpUsStore || {}, { [k]: value });
  void __cmpUsGm.call('storage.set', { key: k, value }).catch((e) => console.warn('[GM] setValue', e));
};
const GM_deleteValue = (key) => {
  __cmpUsRequire('GM_deleteValue');
  const k = String(key);
  if (__cmpUsStore) delete __cmpUsStore[k];
  void __cmpUsGm.call('storage.delete', { key: k }).catch((e) => console.warn('[GM] deleteValue', e));
};
const GM_listValues = () => {
  __cmpUsRequire('GM_listValues');
  return Object.keys(__cmpUsStore || {});
};
const GM_getValues = (keys) => {
  __cmpUsRequire('GM_getValues');
  const read = (k) => {
    const key = String(k);
    return __cmpUsStore && Object.prototype.hasOwnProperty.call(__cmpUsStore, key)
      ? __cmpUsStore[key]
      : undefined;
  };
  if (Array.isArray(keys)) {
    const out = {};
    for (const key of keys) out[String(key)] = read(key);
    return out;
  }
  return Object.assign({}, __cmpUsStore || {});
};
const GM_setValues = (values) => {
  __cmpUsRequire('GM_setValues');
  const entries = values && typeof values === 'object' ? { ...values } : {};
  return __cmpUsGm.call('storage.setMany', { values: entries }).then(() => {
    __cmpUsStore = Object.assign({}, __cmpUsStore || {}, entries);
  });
};
const GM_deleteValues = (keys) => {
  __cmpUsRequire('GM_deleteValues');
  const list = Array.isArray(keys) ? keys.map(String) : [];
  if (!list.length) return Promise.resolve();
  return __cmpUsGm.call('storage.deleteMany', { keys: list }).then(() => {
    for (const key of list) {
      if (__cmpUsStore) delete __cmpUsStore[key];
    }
  });
};
const __cmpUsResourceBytes = (name) => {
  const entry = __cmpUsResources[String(name)];
  if (!entry || !entry.base64) return null;
  const binary = atob(entry.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return { bytes, mime: entry.mime || 'application/octet-stream' };
};
const GM_getResourceText = (name) => {
  __cmpUsRequire('GM_getResourceText');
  const resource = __cmpUsResourceBytes(name);
  return resource ? new TextDecoder().decode(resource.bytes) : null;
};
const GM_getResourceURL = (name) => {
  __cmpUsRequire('GM_getResourceURL');
  const entry = __cmpUsResources[String(name)];
  return entry && entry.base64
    ? 'data:' + (entry.mime || 'application/octet-stream') + ';base64,' + entry.base64
    : null;
};
const __cmpUsValueListeners = new Map();
let __cmpUsValueSeq = 0;
const GM_addValueChangeListener = (key, callback) => {
  __cmpUsRequire('GM_addValueChangeListener');
  if (typeof callback !== 'function') throw new TypeError('GM_addValueChangeListener 需要回调函数');
  const id = ++__cmpUsValueSeq;
  __cmpUsValueListeners.set(id, { key: String(key), callback });
  return id;
};
const GM_removeValueChangeListener = (id) => {
  __cmpUsRequire('GM_removeValueChangeListener');
  __cmpUsValueListeners.delete(Number(id));
};
const __cmpUsDownloads = new Map();
let __cmpUsDownloadSeq = 0;
const __cmpUsBlobToDataUrl = async (blobUrl) => {
  const response = await fetch(blobUrl);
  const blob = await response.blob();
  if (blob.size > 48 * 1024 * 1024) throw new Error('GM_download blob 超过 48MB 上限');
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取 blob 失败'));
    reader.readAsDataURL(blob);
  });
};
const __cmpUsDownloadStart = async (requestId, opts) => {
  let url = String(opts.url || '');
  if (!url) throw new Error('GM_download 缺少 url');
  if (url.startsWith('blob:')) url = await __cmpUsBlobToDataUrl(url);
  const result = await __cmpUsGm.call('download.start', {
    requestId,
    url,
    name: opts.name === undefined ? undefined : String(opts.name),
    saveAs: opts.saveAs === true,
    conflictAction: opts.conflictAction,
    headers: opts.headers && typeof opts.headers === 'object' ? opts.headers : undefined,
    timeout: typeof opts.timeout === 'number' ? opts.timeout : undefined,
  }, 60000);
  const job = __cmpUsDownloads.get(requestId);
  if (job) job.downloadId = result && result.id;
  return result;
};
const GM_download = (details) => {
  __cmpUsRequire('GM_download');
  const opts = typeof details === 'string' ? { url: details } : details || {};
  const requestId = 'd' + (++__cmpUsDownloadSeq);
  const state = { opts, aborted: false, downloadId: null };
  __cmpUsDownloads.set(requestId, state);
  __cmpUsDownloadStart(requestId, opts).catch((error) => {
    __cmpUsDownloads.delete(requestId);
    if (state.aborted) return;
    try {
      if (typeof opts.onerror === 'function') {
        opts.onerror({ error: String((error && error.message) || error), details: error });
      }
    } catch (e) {}
  });
  return {
    abort() {
      if (state.aborted) return;
      state.aborted = true;
      if (state.downloadId !== null) {
        void __cmpUsGm
          .call('download.abort', { downloadId: state.downloadId, requestId })
          .catch(() => {});
      }
      __cmpUsDownloads.delete(requestId);
    },
  };
};
const GM_addStyle = (css) => {
  __cmpUsRequire('GM_addStyle');
  const el = document.createElement('style');
  el.textContent = String(css || '');
  (document.head || document.documentElement).appendChild(el);
  return el;
};
const GM_addElement = (tag, attrs, children) => {
  __cmpUsRequire('GM_addElement');
  const el = document.createElement(typeof tag === 'string' ? tag : 'div');
  if (attrs && typeof attrs === 'object') {
    for (const key of Object.keys(attrs)) {
      if (key === 'textContent') el.textContent = String(attrs[key]);
      else if (key === 'style' && attrs[key] && typeof attrs[key] === 'object') Object.assign(el.style, attrs[key]);
      else el.setAttribute(key, String(attrs[key]));
    }
  }
  if (typeof children === 'string') el.textContent = children;
  else if (children && children.nodeType) el.appendChild(children);
  (document.head || document.documentElement).appendChild(el);
  return el;
};
const __cmpUsXhrPending = new Map();
let __cmpUsXhrSeq = 0;
const __cmpUsBytesFromBase64 = (base64) => {
  const binary = atob(base64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};
const __cmpUsSerializeBody = async (data, headers) => {
  if (data === undefined || data === null) return { dataType: 'text', data: undefined };
  if (typeof data === 'string') return { dataType: 'text', data };
  if (data instanceof URLSearchParams) {
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    }
    return { dataType: 'text', data: data.toString() };
  }
  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    const encoded = new Response(data);
    const contentType = encoded.headers.get('content-type');
    if (contentType) headers['Content-Type'] = contentType;
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return { dataType: 'base64', data: btoa(binary) };
  }
  let bytes = null;
  if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  else if (typeof Blob !== 'undefined' && data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return { dataType: 'base64', data: btoa(binary) };
  }
  return { dataType: 'text', data: String(data) };
};
const GM_xmlhttpRequest = (details) => {
  __cmpUsRequire('GM_xmlhttpRequest');
  const opts = details || {};
  const requestId = 'x' + (++__cmpUsXhrSeq);
  let aborted = false;
  const pending = {
    onprogress: typeof opts.onprogress === 'function' ? opts.onprogress : null,
    upload: opts.upload && typeof opts.upload === 'object' ? opts.upload : null,
    context: opts.context,
    aborted: false,
  };
  __cmpUsXhrPending.set(requestId, pending);
  const finish = () => __cmpUsXhrPending.delete(requestId);
  const start = async () => {
    const headers = Object.assign({}, opts.headers || {});
    let body = { dataType: 'text', data: undefined };
    try {
      body = await __cmpUsSerializeBody(opts.data, headers);
    } catch (error) {
      finish();
      if (!aborted && opts.onerror) {
        opts.onerror({ error: String((error && error.message) || error), readyState: 4, context: opts.context });
      }
      return;
    }
    if (aborted) return;
    try {
      if (opts.onloadstart) opts.onloadstart({ readyState: 1, context: opts.context });
      if (opts.onreadystatechange) opts.onreadystatechange({ readyState: 1, status: 0, context: opts.context });
    } catch (e) {}
    __cmpUsGm
      .call(
        'xhr',
        {
          requestId,
          url: String(opts.url || ''),
          method: String(opts.method || 'GET').toUpperCase(),
          headers,
          data: body.data,
          dataType: body.dataType,
          responseType: opts.responseType || (opts.binary ? 'arraybuffer' : 'text'),
          binary: opts.binary === true,
          timeout: typeof opts.timeout === 'number' ? opts.timeout : undefined,
          redirect: opts.redirect,
          anonymous: opts.anonymous === true,
          nocache: opts.nocache === true,
          progress: !!(pending.onprogress),
          uploadProgress: !!(pending.upload && typeof pending.upload.onprogress === 'function'),
          overrideMimeType: opts.overrideMimeType ? String(opts.overrideMimeType) : undefined,
          user: opts.user,
          password: opts.password,
        },
        (typeof opts.timeout === 'number' ? opts.timeout : 60000) + 5000,
      )
      .then((res) => {
        finish();
        if (aborted) return;
        if (res && res.timeout) {
          if (opts.ontimeout) opts.ontimeout({ readyState: 4, context: opts.context });
          return;
        }
        const response = Object.assign({}, res, { readyState: 4, context: opts.context });
        const type = opts.responseType || (opts.binary ? 'arraybuffer' : 'text');
        try {
          if (type === 'json') response.response = JSON.parse(res.responseText || 'null');
          else if (type === 'arraybuffer') response.response = __cmpUsBytesFromBase64(res.responseBase64).buffer;
          else if (type === 'blob') response.response = new Blob([__cmpUsBytesFromBase64(res.responseBase64)], { type: res.mime || '' });
          else if (type === 'document') {
            const mime = opts.overrideMimeType || res.mime || 'text/html';
            response.response = new DOMParser().parseFromString(
              res.responseText || '',
              /xml/i.test(mime) ? 'application/xml' : 'text/html',
            );
            response.responseXML = response.response;
          } else response.response = res.responseText;
          if (!response.responseXML && /xml/i.test(opts.overrideMimeType || res.mime || '')) {
            try {
              response.responseXML = new DOMParser().parseFromString(
                res.responseText || '',
                'application/xml',
              );
            } catch (xmlError) {}
          }
        } catch (error) {
          if (opts.onerror) opts.onerror({ error: String((error && error.message) || error), readyState: 4, context: opts.context });
          return;
        }
        try {
          if (opts.onreadystatechange) opts.onreadystatechange(response);
          if (opts.onload) opts.onload(response);
        } catch (e) {
          if (opts.onerror) opts.onerror(e);
        }
      })
      .catch((error) => {
        finish();
        if (aborted) return;
        try {
          if (opts.onerror) opts.onerror({ error: String((error && error.message) || error), readyState: 4, context: opts.context });
        } catch (e) {}
      });
  };
  void start();
  return {
    abort() {
      if (aborted) return;
      aborted = true;
      pending.aborted = true;
      finish();
      void __cmpUsGm.call('xhr.abort', { requestId }).catch(() => {});
      try {
        if (opts.onabort) opts.onabort({ readyState: 4, context: opts.context });
      } catch (e) {}
    },
  };
};
const __cmpUsOpenedTabs = new Map();
let __cmpUsOpenTabSeq = 0;
const GM_openInTab = (url, optionsOrActive) => {
  __cmpUsRequire('GM_openInTab');
  const options =
    typeof optionsOrActive === 'boolean'
      ? { active: optionsOrActive }
      : optionsOrActive && typeof optionsOrActive === 'object'
        ? optionsOrActive
        : {};
  const requestId = 'o' + (++__cmpUsOpenTabSeq);
  const handle = {
    id: null,
    closed: false,
    onclose: null,
    close() {
      if (handle.closed) return;
      handle.closed = true;
      void __cmpUsGm.call('openInTab.close', { requestId }).catch(() => {});
    },
  };
  __cmpUsOpenedTabs.set(requestId, handle);
  void __cmpUsGm
    .call('openInTab', {
      requestId,
      url: String(url || ''),
      active: options.active === true,
      insert: options.insert === true,
      setParent: options.setParent === true,
      incognito: options.incognito === true,
    })
    .then((res) => {
      if (handle.closed) {
        void __cmpUsGm.call('openInTab.close', { requestId }).catch(() => {});
        return;
      }
      handle.id = res && res.id;
    })
    .catch((error) => {
      __cmpUsOpenedTabs.delete(requestId);
      console.warn('[GM] openInTab', error);
    });
  return handle;
};

const __cmpUsNotifications = new Map();
let __cmpUsNotificationSeq = 0;
const __cmpUsPageNotification = (opts, requestId) => {
  const text = String(opts.text || opts.title || '');
  const host = document.createElement('div');
  host.style.cssText =
    'position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:320px;padding:10px 14px;border-radius:10px;background:rgba(17,24,39,.95);color:#fff;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25);cursor:pointer;transition:opacity .2s ease;';
  host.textContent = text;
  const state = __cmpUsNotifications.get(requestId);
  const close = (byUser) => {
    host.style.opacity = '0';
    setTimeout(() => host.remove(), 220);
    __cmpUsNotifications.delete(requestId);
    try {
      if (state && typeof state.opts.ondone === 'function') state.opts.ondone(byUser === true);
    } catch (e) {}
  };
  host.addEventListener('click', () => {
    try {
      if (state && typeof state.opts.onclick === 'function') state.opts.onclick();
    } catch (e) {}
    close(false);
  });
  (document.body || document.documentElement).appendChild(host);
  const timeout = typeof opts.timeout === 'number' ? opts.timeout : 5000;
  if (timeout > 0) setTimeout(() => close(false), timeout);
};
const GM_notification = (details, title, image, onclick) => {
  __cmpUsRequire('GM_notification');
  const opts =
    details && typeof details === 'object'
      ? Object.assign({}, details)
      : { text: String(details || ''), title: title || '', image, onclick };
  if (typeof onclick === 'function' && typeof opts.onclick !== 'function') opts.onclick = onclick;
  const requestId = 'n' + (++__cmpUsNotificationSeq);
  const state = { opts, notificationId: null };
  __cmpUsNotifications.set(requestId, state);
  void __cmpUsGm
    .call('notification.create', {
      requestId,
      title: opts.title,
      text: opts.text || opts.message,
      iconUrl: opts.image || opts.iconUrl,
      silent: opts.silent === true,
      timeout: opts.timeout,
      progress: opts.progress,
    })
    .then((res) => {
      if (res && res.id) state.notificationId = res.id;
      else __cmpUsPageNotification(opts, requestId);
    })
    .catch(() => __cmpUsPageNotification(opts, requestId));
  return {
    close() {
      __cmpUsNotifications.delete(requestId);
      if (state.notificationId) {
        void __cmpUsGm
          .call('notification.clear', { id: state.notificationId })
          .catch(() => {});
      }
    },
  };
};

const __cmpUsCookie = (op, details) => {
  __cmpUsRequire('GM_cookie');
  return __cmpUsGm.call('cookie.' + op, details && typeof details === 'object' ? details : {});
};
const GM_cookie = {
  list(details, callback) {
    const promise = __cmpUsCookie('list', details);
    if (typeof callback === 'function') {
      promise.then(
        (cookies) => callback(cookies, null),
        (error) => callback(null, String((error && error.message) || error)),
      );
    }
    return promise;
  },
  set(details, callback) {
    const promise = __cmpUsCookie('set', details);
    if (typeof callback === 'function') {
      promise.then(
        (cookie) => callback(cookie, null),
        (error) => callback(null, String((error && error.message) || error)),
      );
    }
    return promise;
  },
  delete(details, callback) {
    const promise = __cmpUsCookie('delete', details);
    if (typeof callback === 'function') {
      promise.then(
        (result) => callback(result, null),
        (error) => callback(null, String((error && error.message) || error)),
      );
    }
    return promise;
  },
};

const GM_getTab = (callback) => {
  __cmpUsRequire('GM_getTab');
  const promise = __cmpUsGm.call('tab.get', {});
  if (typeof callback === 'function') promise.then((tab) => callback(tab), () => callback({}));
  return promise;
};
const GM_saveTab = (tab) => {
  __cmpUsRequire('GM_saveTab');
  void __cmpUsGm.call('tab.save', { value: tab || {} }).catch(() => {});
};
const GM_getTabs = (callback) => {
  __cmpUsRequire('GM_getTabs');
  const promise = __cmpUsGm.call('tab.all', {});
  if (typeof callback === 'function') promise.then((tabs) => callback(tabs), () => callback({}));
  return promise;
};

const __cmpUsWebRequests = new Map();
let __cmpUsWebRequestSeq = 0;
const GM_webRequest = (rules, listener) => {
  __cmpUsRequire('GM_webRequest');
  const requestId = 'w' + (++__cmpUsWebRequestSeq);
  if (typeof listener === 'function') __cmpUsWebRequests.set(requestId, listener);
  void __cmpUsGm
    .call('webRequest.register', { requestId, rules: Array.isArray(rules) ? rules : [] })
    .catch((error) => console.warn('[GM] webRequest', error));
  return {
    id: requestId,
    remove() {
      __cmpUsWebRequests.delete(requestId);
      void __cmpUsGm.call('webRequest.unregister', { requestId }).catch(() => {});
    },
  };
};

const GM_setClipboard = (text, type) => {
  __cmpUsRequire('GM_setClipboard');
  const value = String(text ?? '');
  const info = type && typeof type === 'object' ? type : { type: type || 'text' };
  const kind = String(info.type || info.mimetype || 'text').toLowerCase();
  const isHtml = kind === 'html' || kind === 'text/html';
  const fallback = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch (e) {}
  };
  if (
    navigator.clipboard &&
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem !== 'undefined'
  ) {
    try {
      const plain = new Blob([value], { type: 'text/plain' });
      const item = isHtml
        ? new ClipboardItem({
            'text/html': new Blob([value], { type: 'text/html' }),
            'text/plain': plain,
          })
        : new ClipboardItem({ 'text/plain': plain });
      navigator.clipboard.write([item]).catch(fallback);
      return;
    } catch (e) {
      // Fall through to the legacy copy path.
    }
  }
  fallback();
};
const __cmpUsMenu = new Map();
let __cmpUsMenuSeq = 0;
const GM_registerMenuCommand = (name, fn, accessKey) => {
  __cmpUsRequire('GM_registerMenuCommand');
  const id = 'm' + (++__cmpUsMenuSeq);
  __cmpUsMenu.set(id, fn);
  void __cmpUsGm.call('menu.register', { id, name: String(name || ''), accessKey: accessKey || '' }).catch((e) => console.warn('[GM] menu', e));
  return id;
};
const GM_unregisterMenuCommand = (id) => {
  __cmpUsRequire('GM_unregisterMenuCommand');
  __cmpUsMenu.delete(String(id));
  void __cmpUsGm.call('menu.unregister', { id: String(id) }).catch(() => {});
};
__cmpUsGm.setEventHandler((data) => {
  if (data.scriptId !== ${scriptId}) return;

  if (data.kind === 'value') {
    const key = String(data.key);
    if (data.deleted) {
      if (__cmpUsStore) delete __cmpUsStore[key];
    } else {
      __cmpUsStore = Object.assign({}, __cmpUsStore || {}, { [key]: data.newValue });
    }
    const remote = data.originInstanceId
      ? data.originInstanceId !== __cmpUsInstanceId
      : data.remote === true;
    for (const listener of __cmpUsValueListeners.values()) {
      if (listener.key !== key) continue;
      try {
        listener.callback(key, data.oldValue, data.newValue, remote);
      } catch (error) {
        console.error('[GM] value change listener failed', error);
      }
    }
    return;
  }

  if (data.kind === 'notification') {
    if (data.instanceId !== __cmpUsInstanceId) return;
    const state = __cmpUsNotifications.get(String(data.requestId || ''));
    if (state) {
      const opts = state.opts || {};
      try {
        if (data.event === 'button' && typeof opts.onclick === 'function') {
          opts.onclick(data.buttonIndex);
        } else if (data.event === 'click' && typeof opts.onclick === 'function') {
          opts.onclick();
        }
        if (data.event === 'timeout' && typeof opts.ontimeout === 'function') {
          opts.ontimeout();
        } else if (typeof opts.ondone === 'function') {
          opts.ondone(data.event === 'closed' ? data.byUser === true : false);
        }
      } catch (error) {
        console.error('[GM] notification callback failed', error);
      }
      __cmpUsNotifications.delete(String(data.requestId || ''));
    }
    return;
  }

  if (data.kind === 'tab') {
    if (data.instanceId !== __cmpUsInstanceId) return;
    const handle = __cmpUsOpenedTabs.get(String(data.requestId || ''));
    if (handle) {
      handle.closed = true;
      try {
        if (typeof handle.onclose === 'function') handle.onclose();
      } catch (error) {
        console.error('[GM] openInTab onclose failed', error);
      }
      __cmpUsOpenedTabs.delete(String(data.requestId || ''));
    }
    return;
  }

  if (data.kind === 'webrequest') {
    if (data.instanceId !== __cmpUsInstanceId) return;
    const listener = __cmpUsWebRequests.get(String(data.requestId || ''));
    if (typeof listener === 'function' && data.data) {
      try {
        listener(data.data, data.action || 'webRequest', data.data);
      } catch (error) {
        console.error('[GM] webRequest listener failed', error);
      }
    }
    return;
  }

  if (data.kind === 'xhr') {
    if (data.instanceId !== __cmpUsInstanceId) return;
    const entry = __cmpUsXhrPending.get(String(data.requestId || ''));
    if (!entry) return;
    const payload = data.data || {};
    try {
      if (data.event === 'uploadprogress') {
        if (entry.upload && typeof entry.upload.onprogress === 'function') entry.upload.onprogress(payload);
      } else if (data.event === 'uploadload') {
        if (entry.upload) {
          if (typeof entry.upload.onload === 'function') entry.upload.onload(payload);
          if (typeof entry.upload.onloadend === 'function') entry.upload.onloadend(payload);
        }
      } else if (data.event === 'uploaderror') {
        if (entry.upload && typeof entry.upload.onerror === 'function') entry.upload.onerror(payload);
      } else if (typeof entry.onprogress === 'function') {
        entry.onprogress(payload);
      }
    } catch (error) {
      console.error('[GM] xhr progress callback failed', error);
    }
    return;
  }

  if (data.kind === 'download') {
    if (data.instanceId !== __cmpUsInstanceId) return;
    const requestId = String(data.requestId || '');
    const job = __cmpUsDownloads.get(requestId);
    if (!job) return;
    const opts = job.opts || {};
    const payload = data.data || {};
    try {
      switch (data.event) {
        case 'load':
          __cmpUsDownloads.delete(requestId);
          if (typeof opts.onload === 'function') opts.onload(payload);
          break;
        case 'error':
          __cmpUsDownloads.delete(requestId);
          if (typeof opts.onerror === 'function') opts.onerror(payload);
          break;
        case 'timeout':
          __cmpUsDownloads.delete(requestId);
          if (typeof opts.ontimeout === 'function') opts.ontimeout(payload);
          else if (typeof opts.onerror === 'function') opts.onerror(payload);
          break;
        case 'progress':
          if (typeof opts.onprogress === 'function') opts.onprogress(payload);
          break;
        default:
          break;
      }
    } catch (error) {
      console.error('[GM] download callback failed', error);
    }
  }
});
__cmpUsGm.setCommandHandler((id) => {
  // Menu commands are addressed to one script (and, when known, one execution)
  // by the relay before they reach this port.
  const fn = __cmpUsMenu.get(String(id));
  if (typeof fn !== 'function') return false;
  try { fn(); } catch (error) { console.error('[GM] menu command failed', error); }
  return true;
});
window.addEventListener('pagehide', (event) => {
  // A bfcache-restored page keeps its port; a real unload closes it. A closed
  // port makes the next GM call bootstrap a fresh channel automatically.
  if (event && event.persisted) return;
  __cmpUsGm.close('page hidden');
});
const GM_info = ${info};
try {
  const uaData = navigator.userAgentData;
  if (uaData) GM_info.userAgentData = { brands: uaData.brands, mobile: uaData.mobile, platform: uaData.platform };
} catch (e) {}
try { GM_info.platform = navigator.platform; } catch (e) {}
const GM_log = (...args) => console.log('[GM]', ...args);
const unsafeWindow = window;
// window.onurlchange (Tampermonkey): fires for pushState/replaceState/popstate/hashchange.
const __cmpUsUrlSubs = window.__cmpUsUrlSubs || (window.__cmpUsUrlSubs = new Set());
let __cmpUsOnUrlChange = null;
try {
  if (!window.__cmpUsUrlHooked) {
    window.__cmpUsUrlHooked = true;
    window.__cmpUsLastUrl = location.href;
    const fireUrlChange = () => {
      const now = location.href;
      if (now === window.__cmpUsLastUrl) return;
      const oldUrl = window.__cmpUsLastUrl;
      window.__cmpUsLastUrl = now;
      for (const fn of Array.from(__cmpUsUrlSubs)) {
        try { fn({ type: 'urlchange', url: now, oldUrl }); } catch (e) {}
      }
    };
    window.__cmpUsFireUrlChange = fireUrlChange;
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      if (typeof original !== 'function') continue;
      history[method] = function (...args) {
        const result = original.apply(this, args);
        setTimeout(fireUrlChange, 0);
        return result;
      };
    }
    window.addEventListener('popstate', fireUrlChange);
    window.addEventListener('hashchange', fireUrlChange);
  }
  Object.defineProperty(window, 'onurlchange', {
    configurable: true,
    get: () => __cmpUsOnUrlChange,
    set: (fn) => {
      if (__cmpUsOnUrlChange) __cmpUsUrlSubs.delete(__cmpUsOnUrlChange);
      __cmpUsOnUrlChange = typeof fn === 'function' ? fn : null;
      if (__cmpUsOnUrlChange) __cmpUsUrlSubs.add(__cmpUsOnUrlChange);
    },
  });
} catch (e) {}
const __cmpUsAsyncSetValue = (key, value) =>
  __cmpUsGm.call('storage.set', { key: String(key), value }).then(() => {
    __cmpUsStore = Object.assign({}, __cmpUsStore || {}, { [String(key)]: value });
    return undefined;
  });
const __cmpUsAsyncDeleteValue = (key) =>
  __cmpUsGm.call('storage.delete', { key: String(key) }).then(() => {
    if (__cmpUsStore) delete __cmpUsStore[String(key)];
    return undefined;
  });
const GM = {
  info: GM_info,
  log: GM_log,
  getValue: async (key, fallback) => GM_getValue(key, fallback),
  setValue: (key, value) => {
    __cmpUsRequire('GM_setValue');
    return __cmpUsAsyncSetValue(key, value);
  },
  deleteValue: (key) => {
    __cmpUsRequire('GM_deleteValue');
    return __cmpUsAsyncDeleteValue(key);
  },
  listValues: async () => GM_listValues(),
  getValues: async (keys) => GM_getValues(keys),
  setValues: (values) => GM_setValues(values),
  deleteValues: (keys) => GM_deleteValues(keys),
  getResourceText: async (name) => GM_getResourceText(name),
  getResourceUrl: async (name) => GM_getResourceURL(name),
  addStyle: async (css) => GM_addStyle(css),
  addElement: async (...args) => GM_addElement(...args),
  xmlHttpRequest: (details) =>
    new Promise((resolve, reject) => {
      GM_xmlhttpRequest(
        Object.assign({}, details, {
          onload: resolve,
          onerror: (error) => reject(new Error(String((error && error.error) || 'request failed'))),
          ontimeout: () => reject(new Error('GM.xmlHttpRequest timeout')),
        }),
      );
    }),
  download: (details) =>
    new Promise((resolve, reject) => {
      GM_download(
        Object.assign({}, details, {
          onload: resolve,
          onerror: (error) => reject(new Error(String((error && error.error) || 'download failed'))),
          ontimeout: () => reject(new Error('GM.download timeout')),
        }),
      );
    }),
  notification: async (details) => GM_notification(details),
  openInTab: async (url, options) => GM_openInTab(url, options),
  setClipboard: async (text, type) => {
    GM_setClipboard(text, type);
  },
  registerMenuCommand: async (...args) => GM_registerMenuCommand(...args),
  unregisterMenuCommand: async (id) => {
    GM_unregisterMenuCommand(id);
  },
  addValueChangeListener: async (key, fn) => GM_addValueChangeListener(key, fn),
  removeValueChangeListener: async (id) => {
    GM_removeValueChangeListener(id);
  },
  cookie: {
    list: (details) => GM_cookie.list(details),
    set: (details) => GM_cookie.set(details),
    delete: (details) => GM_cookie.delete(details),
  },
  getTab: () => GM_getTab(),
  saveTab: async (tab) => {
    GM_saveTab(tab);
  },
  getTabs: () => GM_getTabs(),
  webRequest: (rules, listener) => GM_webRequest(rules, listener),
};
// GM functions are intentionally *not* written to window: they are plain
// const bindings in the wrapper's closure, which is where the user script
// reads them from (Tampermonkey semantics). A page script therefore cannot
// call GM_* directly or use them to reach the bridge.
`;
}

export function wrapUserScriptCode(
  script: UserScript,
  options: WrapUserScriptOptions = {},
): string {
  const condition = userScriptConditionExpression(script);
  const enforceUrl = options.enforceUrl !== false;
  const guard = enforceUrl && condition ? `if (!(${condition})) return;` : '';
  const name = JSON.stringify(script.name);
  // Manual runs may execute imported GM scripts before the relay is injected;
  // the shim still works because the engine injects the relay first.
  const shim = userScriptUsesGm(script)
    ? `${buildGmShimCode(script, {
        bridgeToken: options.bridgeToken,
        extensionVersion: options.extensionVersion,
        resources: options.resources,
      })}\n  await __cmpUsGmInit();\n`
    : '';
  const prelude = (options.requiresCode ?? []).filter(Boolean).join('\n');
  if (options.silent) {
    return `(async () => {\n  ${guard}\n  ${shim}\n  try {\n${prelude}\n${script.code}\n  } catch (e) {\n    console.error('[ChromaBridge userscript] ' + ${name}, e);\n  }\n})();`;
  }
  return `(async () => {\n  ${guard}\n  ${shim}\n  ${USER_SCRIPT_TOAST_HELPER}\n  let __cmpUsOk = true;\n  try {\n${prelude}\n${script.code}\n  } catch (e) {\n    __cmpUsOk = false;\n    console.error('[ChromaBridge userscript] ' + ${name}, e);\n  } finally {\n    __cmpUsToast(${name}, __cmpUsOk);\n  }\n})();`;
}

export const CSDN_USER_SCRIPT_CODE = String.raw`(() => {
  const HOST = location.hostname;
  const setCookie = (name, value, maxAge) => {
    try {
      document.cookie =
        name + '=' + encodeURIComponent(value) +
        '; path=/; domain=.csdn.net; max-age=' + maxAge + '; SameSite=Lax';
    } catch (e) {}
  };
  const getCookie = (name) => {
    try {
      const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    } catch (e) {
      return '';
    }
  };

  // Remember the last blog page in a .csdn.net cookie so the passport page,
  // which is a different origin, can still return to the article. Only blog
  // pages write it: www/search tabs loading in the background used to
  // overwrite the cookie and break the bounce.
  if (HOST === 'blog.csdn.net') {
    try {
      sessionStorage.setItem('__cmp_csdn_last', location.href);
    } catch (e) {}
    setCookie('__cmp_us_last', location.href, 86400);
  }

  // Bounce back from CSDN's forced login redirect when it came from a blog page.
  if (HOST === 'passport.csdn.net') {
    let back = getCookie('__cmp_us_last');
    if (!back) {
      try {
        back = sessionStorage.getItem('__cmp_csdn_last') || '';
      } catch (e) {}
    }
    if (!back) back = document.referrer || '';
    const fromBlog = /^https?:\/\/blog\.csdn\.net\//i.test(back);
    if (fromBlog && !getCookie('__cmp_us_back')) {
      setCookie('__cmp_us_back', '1', 30);
      location.replace(back);
    }
    return;
  }

  // Selectors verified on blog article pages, blog home, www home and search
  // (2026-11). Most CSDN ads live in the Kunpeng network: [id^="kp_box"]
  // shells, side skin slots, VIP motion panels and scratch/1024 promo cards.
  const AD_SELECTORS = [
    '[id^="kp_box"]',
    '.kp_bos_swiper',
    '.kp_bos_swiper_ban',
    '.banner-ad',
    '.ad_fullWidth',
    '.ad-wrap',
    '.blog-banner',
    '.nav-item--campaign-ad',
    '.simple-ad-slot',
    '.simple-ad-slot__fixed',
    '.simple-ad-bg',
    '.so-skin-ad-slot',
    '.so-skin-ad-slot__fixed',
    '.so-skin-ad-slot__html',
    '.csdn-vip-motion',
    '#csdn-scratch-ad',
    '#csdn-1024-ad',
    '.ad-panel',
    '.btn-code-notes',
    '.toolbar-btn-vip',
    '.csdn-plugin-vip-header',
    '.csdn-plugin-vip-rights',
    '.simple-recommend',
    '.recommend-box',
    '.insert-baidu-box',
    '.program-box',
    '.adsbygoogle',
    '.hide-article-box',
    '.readmore-mask',
    '.article-show-more',
    '#btn-readmore',
    '.passport-login-container',
    '.passport-login',
    '.login-mark',
    '.login-box',
    '#passportbox',
    '#loginBox',
    '.modal-mask',
    '.csdn-popup',
    '.csdn-login',
  ];

  const CSS =
    AD_SELECTORS.join(',') +
    '{display:none!important;}' +
    '.has-ad-slots{padding-left:0!important;padding-right:0!important;}' +
    '.has-ad-slots,.has-simple-ad-background-skin,.so-skin-ad-stage{' +
    'background-image:none!important;background-color:transparent!important;}' +
    '.simple-column-page .container,.simple-column-page #mainBox{' +
    'max-width:1200px!important;width:auto!important;}' +
    'html,body{overflow:auto!important;}' +
    '#article_content,.article_content{height:auto!important;max-height:none!important;' +
    'overflow:visible!important;}';

  // Third-party ad frames (Kunpeng, Baidu, Google) are easiest to remove.
  const AD_IFRAME =
    /kunpeng-sc\.csdnimg\.cn|kunpeng-sc|pos\.baidu\.com|cpro\.baidu\.com|googlesyndication|doubleclick/i;

  // CSDN's edit_copy_code.js turns code-block copy buttons into "登录复制"
  // (clicking opens the login box) and binds analytics handlers to copy events.
  // Replace the button behavior with a real copy and stop the page handlers.
  let copyFixInstalled = false;

  const copyToClipboard = (text) => {
    const fallback = () => {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      } catch (e) {}
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(fallback);
        return;
      }
    } catch (e) {}
    fallback();
  };

  const installCopyFix = () => {
    if (copyFixInstalled) return;
    copyFixInstalled = true;
    // Keep the native copy but stop CSDN's copy analytics/hijack listeners.
    document.addEventListener('copy', (e) => {
      e.stopImmediatePropagation();
    }, true);
    // Capture phase runs before the button's inline onclick / jQuery handlers.
    document.addEventListener('click', (e) => {
      const target = e.target;
      const btn = target && target.closest ? target.closest('.hljs-button') : null;
      if (!btn) return;
      const pre = btn.closest('pre');
      const code = pre && pre.querySelector('code');
      if (!code) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      copyToClipboard((code.innerText || '').replace(/\u00a0/g, ' '));
      btn.dataset.title = '已复制';
      try { clearTimeout(btn.__cmpCopyTimer); } catch (err) {}
      btn.__cmpCopyTimer = setTimeout(() => { btn.dataset.title = '复制'; }, 2000);
    }, true);
  };

  const fixCopyButtons = () => {
    installCopyFix();
    for (const btn of document.querySelectorAll('.hljs-button')) {
      if (btn.getAttribute('onclick')) btn.removeAttribute('onclick');
      if (btn.classList.contains('signin')) btn.classList.remove('signin');
      if (btn.classList.contains('active')) btn.classList.remove('active');
      if (btn.dataset.title === '登录复制') btn.dataset.title = '复制';
    }
  };

  const hide = (el) => {
    // Inline !important beats both CSDN's stylesheet !important rules and any
    // later class changes, while keeping the node in the DOM: CSDN's own
    // scripts append into some of these containers, and removing them makes
    // the page throw (which used to wipe parts of the www homepage).
    if (el.style.getPropertyValue('display') !== 'none' ||
        el.style.getPropertyPriority('display') !== 'important') {
      el.style.setProperty('display', 'none', 'important');
    }
  };

  const clean = () => {
    try {
      if (!document.getElementById('__cmp_csdn_style')) {
        const style = document.createElement('style');
        style.id = '__cmp_csdn_style';
        style.textContent = CSS;
        (document.head || document.documentElement).appendChild(style);
      }
      for (const sel of AD_SELECTORS) {
        document.querySelectorAll(sel).forEach(hide);
      }
      for (const frame of document.querySelectorAll('iframe')) {
        if (AD_IFRAME.test(frame.src || '')) hide(frame);
      }
      // Inline "本文还有配套的精品资源，点击获取" download promos.
      for (const p of document.querySelectorAll('#content_views p, .blog-content-box p')) {
        const a = p.querySelector('a[href*="download.csdn.net"]');
        if (a && /点击获取|精品资源/.test(p.textContent || '')) hide(p);
      }
      fixCopyButtons();
    } catch (e) {}
  };

  clean();
  const root = document.documentElement || document;
  new MutationObserver(clean).observe(root, { childList: true, subtree: true });
  setInterval(clean, 2000);
  window.addEventListener('load', clean);
})();`;

export const COPY_UNLOCK_USER_SCRIPT_CODE = String.raw`(() => {
  const STYLE_ID = '__cmp_copy_unlock_style';
  const HANDLER_ATTRS = [
    'oncopy', 'oncut', 'onpaste', 'onbeforecopy', 'onbeforecut', 'onbeforepaste',
    'oncontextmenu', 'onselectstart', 'onselect', 'ondragstart', 'onmousedown',
    'onmouseup', 'unselectable',
  ];
  const SELECT_TEXT =
    'user-select:text!important;-webkit-user-select:text!important;' +
    '-moz-user-select:text!important;-ms-user-select:text!important;' +
    '-webkit-touch-callout:default!important;';
  const TEXT_TAGS =
    'div,p,span,pre,code,article,section,main,td,li,h1,h2,h3,h4,h5,h6,a,b,' +
    'strong,em,small,table,tr,dd,dt,blockquote,figcaption';

  const copyText = (text) => {
    const fallback = () => {
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.cssText = 'position:fixed;left:-9999px;top:0;';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      } catch (e) {}
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(fallback);
        return;
      }
    } catch (e) {}
    fallback();
  };

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent =
      '*,html,body{' + SELECT_TEXT + '}' +
      '::selection{background:#2563eb!important;color:#fff!important;}' +
      '#_copy,#select-tooltip,#sfModal,.modal-backdrop,div[id^=reader-helper]{display:none!important;}';
    (document.head || document.documentElement).appendChild(style);
  };

  const clearProps = (target) => {
    if (!target) return;
    for (const prop of [
      'oncopy', 'oncut', 'onpaste', 'oncontextmenu', 'onselectstart', 'ondragstart',
      'onmousedown', 'onmouseup', 'onkeydown', 'onkeyup',
    ]) {
      try { target[prop] = null; } catch (e) {}
    }
    try {
      target.style.setProperty('user-select', 'text', 'important');
      target.style.setProperty('-webkit-user-select', 'text', 'important');
    } catch (e) {}
  };

  const clearHandlers = (root) => {
    const scope = root && root.querySelectorAll ? root : document;
    const selector = HANDLER_ATTRS.map((a) => '[' + a + ']').join(',');
    try {
      for (const el of scope.querySelectorAll(selector)) {
        for (const attr of HANDLER_ATTRS) {
          if (el.hasAttribute(attr)) el.removeAttribute(attr);
        }
      }
    } catch (e) {}
    clearProps(document);
    clearProps(document.documentElement);
    clearProps(document.body);
  };

  const fixUserSelect = (el) => {
    if (!el || el.nodeType !== 1) return;
    try {
      const cs = getComputedStyle(el);
      if (cs.userSelect === 'none' || cs.webkitUserSelect === 'none') {
        el.style.setProperty('user-select', 'text', 'important');
        el.style.setProperty('-webkit-user-select', 'text', 'important');
      }
    } catch (e) {}
  };

  const fixAllUserSelect = () => {
    try {
      for (const el of document.querySelectorAll(TEXT_TAGS)) fixUserSelect(el);
      for (const el of document.querySelectorAll('[style]')) {
        if (/user-select\s*:\s*none/i.test(el.getAttribute('style') || '')) fixUserSelect(el);
      }
    } catch (e) {}
  };

  const idle = (fn) => {
    const ric = window.requestIdleCallback;
    if (typeof ric === 'function') ric.call(window, () => fn(), { timeout: 1000 });
    else setTimeout(fn, 50);
  };

  // Native actions still happen; only page handlers (the hooks) are stopped.
  for (const type of [
    'copy', 'cut', 'paste', 'contextmenu', 'selectstart', 'dragstart',
    'beforecopy', 'beforecut', 'beforepaste',
  ]) {
    window.addEventListener(type, (e) => {
      e.stopImmediatePropagation();
    }, true);
  }
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = (e.key || '').toLowerCase();
    if (key === 'c' || key === 'x' || key === 'a') e.stopImmediatePropagation();
  }, true);

  let tipHost = null;
  let tipText = '';
  let tipTimer = null;

  const hideTip = () => {
    if (tipHost) tipHost.style.display = 'none';
  };

  const ensureTip = () => {
    if (tipHost && tipHost.isConnected) return tipHost;
    tipHost = document.createElement('div');
    tipHost.id = '__cmp_copy_tip_host';
    tipHost.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;display:none;';
    const root = tipHost.attachShadow({ mode: 'open' });
    root.innerHTML =
      '<style>' +
      'button{all:initial;display:block;padding:6px 12px;border-radius:8px;' +
      'background:#111827;color:#fff;font:13px/1.2 -apple-system,BlinkMacSystemFont,' +
      '"Segoe UI",sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25);cursor:pointer;' +
      'border:0}button:active{transform:scale(.98)}' +
      '</style><button type="button">复制选中内容</button>';
    const button = root.querySelector('button');
    button.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      e.stopImmediatePropagation();
    }, true);
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      copyText(tipText);
      hideTip();
    }, true);
    (document.documentElement || document.body).appendChild(tipHost);
    return tipHost;
  };

  const showTip = (x, y, text) => {
    tipText = text;
    const host = ensureTip();
    host.style.left = Math.max(8, Math.min(x, window.innerWidth - 120)) + 'px';
    host.style.top = Math.max(8, Math.min(y, window.innerHeight - 48)) + 'px';
    host.style.display = 'block';
    try { clearTimeout(tipTimer); } catch (e) {}
    tipTimer = setTimeout(hideTip, 4000);
  };

  window.addEventListener('mouseup', (e) => {
    const selection = window.getSelection ? window.getSelection() : null;
    const text = selection ? selection.toString() : '';
    if (!text.trim()) {
      hideTip();
      return;
    }
    if (e.target && e.target.closest && e.target.closest('#__cmp_copy_tip_host')) return;
    showTip(e.clientX + 12, e.clientY + 12, text);
  }, true);
  window.addEventListener('scroll', hideTip, true);

  let scheduled = null;
  const maintain = () => {
    ensureStyle();
    clearHandlers();
  };
  const scheduleMaintain = () => {
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      maintain();
    }, 300);
  };

  ensureStyle();
  maintain();
  idle(fixAllUserSelect);
  document.addEventListener('DOMContentLoaded', () => {
    maintain();
    idle(fixAllUserSelect);
  });
  window.addEventListener('load', () => {
    maintain();
    idle(fixAllUserSelect);
    setTimeout(fixAllUserSelect, 1000);
    setTimeout(fixAllUserSelect, 3000);
  });
  if (document.documentElement) {
    new MutationObserver(scheduleMaintain).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'oncopy', 'oncut', 'onpaste', 'oncontextmenu',
        'onselectstart', 'ondragstart', 'onmousedown', 'onmouseup', 'unselectable'],
    });
  }
  setInterval(maintain, 2000);
})();`;

export function normalizeUserScripts(input: unknown): UserScript[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter(
      (s): s is UserScript => !!s && typeof s === 'object' && typeof (s as any).id === 'string',
    )
    .map((s) => {
      const stringList = (value: unknown): string[] | undefined => {
        if (!Array.isArray(value)) return undefined;
        const list = value.map((item) => String(item ?? '').trim()).filter(Boolean);
        return list.length ? list : undefined;
      };
      return {
        id: s.id,
        name: typeof s.name === 'string' && s.name.trim() ? s.name : s.id,
        enabled: s.enabled !== false,
        order: Number.isFinite(Number(s.order)) ? Number(s.order) : 100,
        runAt:
          s.runAt === 'document_start' || s.runAt === 'document_end' || s.runAt === 'document_idle'
            ? s.runAt
            : 'document_idle',
        matchType:
          s.matchType === 'pattern' ||
          s.matchType === 'contains' ||
          s.matchType === 'regex' ||
          s.matchType === 'manual'
            ? s.matchType
            : 'manual',
        matchValue: typeof s.matchValue === 'string' ? s.matchValue : '',
        code: typeof s.code === 'string' ? s.code : '',
        builtin: s.builtin === true,
        updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : undefined,
        namespace: typeof s.namespace === 'string' ? s.namespace : undefined,
        version: typeof s.version === 'string' ? s.version : undefined,
        description: typeof s.description === 'string' ? s.description : undefined,
        author: typeof s.author === 'string' ? s.author : undefined,
        homepage: typeof s.homepage === 'string' ? s.homepage : undefined,
        includes: stringList(s.includes),
        excludes: stringList(s.excludes),
        excludeMatches: stringList(s.excludeMatches),
        icon: typeof s.icon === 'string' && s.icon.trim() ? s.icon.trim() : undefined,
        grants: stringList(s.grants),
        connects: stringList(s.connects),
        requires: stringList(s.requires),
        resources: Array.isArray(s.resources)
          ? s.resources
              .filter(
                (r): r is { name: string; url: string } =>
                  !!r &&
                  typeof r === 'object' &&
                  typeof r.name === 'string' &&
                  typeof r.url === 'string',
              )
              .map((r) => ({ name: r.name.trim(), url: r.url.trim() }))
              .filter((r) => r.name && r.url)
          : undefined,
        allFrames: s.allFrames === true,
        source:
          s.source === 'builtin' || s.source === 'user' || s.source === 'imported'
            ? s.source
            : s.builtin === true
              ? 'builtin'
              : 'user',
        unnamedImport: s.unnamedImport === true ? true : undefined,
      };
    });
}
