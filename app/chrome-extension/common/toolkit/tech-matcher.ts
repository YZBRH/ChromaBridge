/**
 * Technology fingerprint matcher, adapted from CyberHelper's implementation of
 * the Wappalyzer detection model and community dataset (GPL-3.0 data; see THIRD_PARTY_NOTICES).
 * Runs in a page context because `dom` evidence needs `document`.
 */

export interface TechDetection {
  name: string;
  confidence: number;
  version?: string;
  categories: string[];
  description?: string;
  website?: string;
  icon?: string;
}

export interface TechDef {
  cats?: number[];
  html?: string | string[];
  meta?: Record<string, string | string[]>;
  scriptSrc?: string | string[];
  scripts?: string | string[];
  js?: Record<string, string>;
  dom?: string | string[] | Record<string, unknown>;
  headers?: Record<string, string | string[]>;
  cookies?: Record<string, string | string[]>;
  text?: string | string[];
  url?: string | string[];
  xhr?: string | string[];
  /** Selector/declaration text observed in CSSOM (including adopted sheets). */
  css?: string | string[];
  /** Same-origin probe path -> expected response body pattern ('' means existence). */
  probe?: Record<string, string>;
  /** Patterns matched against a same-origin /robots.txt body. */
  robots?: string | string[];
  /** Resource-timing URLs keyed by their initiator type (not just XHR). */
  resource?: string | string[];
  implies?: string | string[];
  excludes?: string | string[];
  requires?: string | string[];
  requiresCategory?: number | number[];
  website?: string;
  description?: string;
  icon?: string;
  hidden?: boolean;
  /**
   * Dataset fields deliberately not evaluated for privacy/scope: `dns` (DoH
   * resolution) and `certIssuer` (certificate lookup). `oss`, `pricing`,
   * `saas` and `cpe` are descriptive metadata, not page evidence.
   */
}

export interface TechDb {
  technologies: Record<string, TechDef>;
  categories: Record<string, { name: string; groups?: number[]; priority?: number }>;
  groups?: Record<string, { name: string }>;
}

/** A raw cookie name/value pair, preserving the case and characters of the wire format. */
export interface TechCookiePair {
  name: string;
  value: string;
}

/** Cookie evidence may be a lower-cased name map or raw, case-preserving pairs. */
export type TechCookieEvidence = Record<string, string> | TechCookiePair[];

export interface TechEvidence {
  url: string;
  html: string;
  meta: Record<string, string>;
  scriptSrcs: string[];
  inlineScripts: string[];
  text: string;
  cookies: TechCookieEvidence;
  /**
   * Case-preserving cookie pairs. Prefer this over the lower-cased `cookies`
   * map when the producer can supply it: cookie name rules are regexes and
   * case-sensitive cookie names (for example `__Host-...`) must survive.
   */
  cookiePairs?: TechCookiePair[];
  headers: Record<string, string>;
  js: Record<string, string>;
  /** Resource/XHR URLs observed by the page (performance resource timing). */
  xhr?: string[];
  /** CSSOM rule text collected from same-document and open shadow-root sheets. */
  css?: string[];
  /** Same-origin probe results keyed by dataset path; only successful fetches appear. */
  probe?: Record<string, string>;
  /** Bodies of a same-origin /robots.txt response (one entry per scan). */
  robots?: string[];
  /** Every performance resource URL (script/img/fetch/...) for `resource` rules. */
  resource?: string[];
}

interface Compiled {
  regex: RegExp | null;
  version: string;
  confidence: number;
}

interface FoundTech {
  confidence: number;
  version: string;
  /** Number of distinct evidence fields that matched (used only to break ties). */
  hits: number;
  /** Dataset position, used as the final deterministic tie-break. */
  order: number;
}

const cache = new Map<string, Compiled>();

/**
 * Rewrite `+`/`*` wildcards from the Wappalyzer dataset into bounded
 * quantifiers without touching characters inside a character class or after a
 * backslash:
 *
 * - `[^"+]` and `[\w+\-]` keep their literal `+` (a class member, not a
 *   quantifier).
 * - `\*` and `\+` stay escaped literals (e.g. Bootstrap's `/*!` banner).
 * - Slashes are deliberately left alone: `RegExp` is constructed from a string,
 *   so `/` needs no escaping and adding one would break `\/` patterns.
 */
function rewriteWildcards(source: string): string {
  // `(?i)` is an inline flag in the upstream dataset; JS regexes take flags
  // out-of-band and every rule is already compiled case-insensitively.
  let src = source;
  while (src.startsWith('(?i)')) src = src.slice(4);
  let out = '';
  let inClass = false;
  let escaped = false;
  for (const char of src) {
    if (escaped) {
      out += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      out += char;
      escaped = true;
      continue;
    }
    if (char === '[') {
      inClass = true;
      out += char;
      continue;
    }
    if (char === ']' && inClass) {
      inClass = false;
      out += char;
      continue;
    }
    if (!inClass && char === '+') {
      out += '{1,250}';
      continue;
    }
    if (!inClass && char === '*') {
      out += '{0,250}';
      continue;
    }
    out += char;
  }
  return out;
}

function compile(raw: string | number): Compiled {
  const key = String(raw);
  const hit = cache.get(key);
  if (hit) return hit;
  const parts = key.split('\\;');
  const src = rewriteWildcards(parts[0]);
  let regex: RegExp | null = null;
  try {
    regex = new RegExp(src, 'i');
  } catch {
    regex = null;
  }
  const attrs: Record<string, string> = {};
  for (const part of parts.slice(1)) {
    const idx = part.indexOf(':');
    if (idx > 0) attrs[part.slice(0, idx)] = part.slice(idx + 1);
  }
  const parsedConfidence = Number.parseInt(attrs.confidence ?? '', 10);
  const compiled: Compiled = {
    regex,
    version: attrs.version || '',
    // `confidence:0` is meaningful in the dataset; `|| 100` used to turn it
    // into a full-confidence match and create false positives.
    confidence: Number.isFinite(parsedConfidence) ? parsedConfidence : 100,
  };
  cache.set(key, compiled);
  return compiled;
}

/**
 * Compile one dataset pattern (including its `\;confidence:`/`\;version:`
 * attributes) and expose the resulting regex. Used by the dataset-wide
 * regression test; returns `null` when the pattern cannot be compiled.
 */
export function compilePattern(raw: string | number): RegExp | null {
  return compile(raw).regex;
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function exec(pattern: Compiled, value: string): RegExpExecArray | null {
  if (!pattern.regex || !value) return null;
  pattern.regex.lastIndex = 0;
  return pattern.regex.exec(value);
}

function resolveVersion(pattern: Compiled, value: string): string {
  if (!pattern.version) return '';
  const match = pattern.regex ? pattern.regex.exec(value) : null;
  if (!match) return '';
  let version = pattern.version;
  match.forEach((group, index) => {
    if (String(group ?? '').length > 10) return;
    const ternary = new RegExp(`\\\\${index}\\?([^:]+):(.*)$`).exec(version);
    if (ternary && ternary.length === 3) {
      version = version.replace(ternary[0], group ? ternary[1] : ternary[2]);
    }
    version = version.replace(new RegExp(`\\\\${index}`, 'g'), group || '');
  });
  return version.replace(/\\\d/, '').trim();
}

function testOneToOne(
  patterns: string | string[] | undefined,
  value: string,
): { conf: number; version: string } | null {
  let best: { conf: number; version: string } | null = null;
  for (const pattern of asArray(patterns)) {
    const compiled = compile(pattern);
    if (!exec(compiled, value)) continue;
    const result = { conf: compiled.confidence, version: resolveVersion(compiled, value) };
    // Pattern order is not a confidence guarantee: a later, more specific
    // rule (e.g. a vendor script path) can carry a higher confidence.
    if (!best || result.conf > best.conf) best = result;
  }
  return best;
}

function testOneToMany(
  patterns: string | string[] | undefined,
  values: string[],
): { conf: number; version: string } | null {
  let best: { conf: number; version: string } | null = null;
  for (const value of values) {
    const result = testOneToOne(patterns, value);
    if (result && (!best || result.conf > best.conf)) best = result;
  }
  return best;
}

function testMap(
  map: Record<string, string | string[]> | undefined,
  evidence: Record<string, string | string[]>,
): { conf: number; version: string } | null {
  if (!map) return null;
  let best: { conf: number; version: string } | null = null;
  for (const [key, patterns] of Object.entries(map)) {
    const raw = evidence[key.toLowerCase()];
    if (raw === undefined) continue;
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      const result = testOneToOne(patterns, value);
      if (result && (!best || result.conf > best.conf)) best = result;
    }
  }
  return best;
}

const DANGEROUS_JS_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * Normalize a JS global path from the dataset: trim whitespace and drop any
 * leading dots (`.__NEXT_DATA__.gsp` -> `__NEXT_DATA__.gsp`). The probe stores
 * values under this normalized key, so lookup and collection must agree.
 */
export function normalizeJsPath(path: string): string {
  let normalized = String(path).trim();
  while (normalized.startsWith('.')) normalized = normalized.slice(1);
  return normalized;
}

/**
 * Reject only paths that could mutate or walk the prototype chain. Any other
 * dot-separated segment is allowed and read with bracket access, so dataset
 * paths such as `sessionStorage.sveltekit:scroll` are not special-cased.
 */
export function isSafeJsPath(path: string): boolean {
  return !normalizeJsPath(path)
    .split('.')
    .some((segment) => DANGEROUS_JS_SEGMENTS.has(segment));
}

/** Read a normalized JS path with bracket access. Returns `undefined` when unsafe or absent. */
export function readJsPath(root: unknown, path: string): unknown {
  if (!isSafeJsPath(path)) return undefined;
  let current: unknown = root;
  for (const segment of normalizeJsPath(path).split('.')) {
    if (current === null || current === undefined) return undefined;
    try {
      current = (current as Record<string, unknown>)[segment];
    } catch {
      return undefined;
    }
  }
  return current;
}

/**
 * Normalize page globals once per scan. Every technology with a `js` rule reads
 * from this map; rebuilding it per technology made a scan of a large page
 * quadratic (3364 techs x N globals).
 */
export function normalizeJsEvidence(evidence: Record<string, string>): Map<string, string> {
  const normalized = new Map<string, string>();
  for (const [key, value] of Object.entries(evidence)) {
    if (!isSafeJsPath(key)) continue;
    if (value === undefined || value === '') continue;
    normalized.set(normalizeJsPath(key), value);
  }
  return normalized;
}

interface PreparedJsRule {
  /** Normalized dataset key, computed once per `tech.js` object. */
  key: string;
  /** Compiled dataset pattern; `compile` is cached by raw source. */
  compiled: Compiled;
}

const preparedJsCache = new WeakMap<Record<string, string>, PreparedJsRule[]>();

/**
 * Precompute a technology's normalized JS keys and compiled patterns once. The
 * dataset is static, so the WeakMap keyed by the `tech.js` object turns this
 * into dataset-load work instead of per-scan work.
 */
function preparedJsRules(js: Record<string, string> | undefined): PreparedJsRule[] {
  if (!js) return [];
  const cached = preparedJsCache.get(js);
  if (cached) return cached;
  const rules: PreparedJsRule[] = [];
  for (const [key, raw] of Object.entries(js)) {
    if (!isSafeJsPath(key)) continue;
    rules.push({ key: normalizeJsPath(key), compiled: compile(raw) });
  }
  preparedJsCache.set(js, rules);
  return rules;
}

function testJsMap(
  rules: PreparedJsRule[],
  values: Map<string, string>,
): { conf: number; version: string } | null {
  if (!rules.length || !values.size) return null;
  let best: { conf: number; version: string } | null = null;
  for (const rule of rules) {
    const value = values.get(rule.key);
    if (value === undefined || value === '') continue;
    if (exec(rule.compiled, value)) {
      const result = {
        conf: rule.compiled.confidence,
        version: resolveVersion(rule.compiled, value),
      };
      if (!best || result.conf > best.conf) best = result;
    }
  }
  return best;
}

function cookiePairs(evidence: TechEvidence): TechCookiePair[] {
  if (evidence.cookiePairs && evidence.cookiePairs.length) return evidence.cookiePairs;
  const cookies = evidence.cookies;
  if (Array.isArray(cookies)) {
    return cookies.filter((pair) => pair && typeof pair.name === 'string');
  }
  return Object.entries(cookies ?? {}).map(([name, value]) => ({ name, value }));
}

/**
 * Cookie value rules with an empty pattern (or only attributes such as
 * `\;version:GA4`) mean "the cookie exists", so they match even when the
 * cookie value itself is empty.
 */
function testCookieValue(
  patterns: string | string[] | undefined,
  value: string,
): { conf: number; version: string } | null {
  let best: { conf: number; version: string } | null = null;
  for (const raw of asArray(patterns)) {
    const compiled = compile(raw);
    const body = String(raw).split('\\;')[0];
    const matched = body === '' ? true : exec(compiled, value);
    if (!matched) continue;
    const result = {
      conf: compiled.confidence,
      version: body === '' ? compiled.version : resolveVersion(compiled, value),
    };
    if (!best || result.conf > best.conf) best = result;
  }
  return best;
}

/**
 * Cookie rules use regex names (`SESS[a-f0-9]{32}`, `connect\.sid`,
 * `(?i)ltpatoken`, `_ga_*`) as well as exact names (`__Host-next-auth...`).
 * Match the raw, case-preserving name first, then the value rule; exact names
 * are compared case-insensitively so the lower-cased DOM cookie map still
 * works, while `cookiePairs` keeps the original case for regex rules.
 */
function testCookieMap(
  map: Record<string, string | string[]> | undefined,
  evidence: TechEvidence,
): { conf: number; version: string } | null {
  if (!map) return null;
  const pairs = cookiePairs(evidence);
  if (!pairs.length) return null;
  let best: { conf: number; version: string } | null = null;
  const consider = (result: { conf: number; version: string } | null) => {
    if (result && (!best || result.conf > best.conf)) best = result;
  };

  for (const [key, patterns] of Object.entries(map)) {
    const exactName = key.toLowerCase();
    const exact = pairs.find((pair) => pair.name.toLowerCase() === exactName);
    if (exact) {
      consider(testCookieValue(patterns, exact.value));
      continue;
    }
    const namePattern = compile(key);
    if (!namePattern.regex) continue;
    for (const pair of pairs) {
      if (!exec(namePattern, pair.name)) continue;
      consider(testCookieValue(patterns, pair.value));
    }
  }
  return best;
}

function considerResult(
  best: { conf: number; version: string } | null,
  result: { conf: number; version: string },
): { conf: number; version: string } {
  if (!best) return result;
  if (result.conf > best.conf) return result;
  if (!best.version && result.version) return { ...best, version: result.version };
  return best;
}

/**
 * Same-origin probe rules are keyed by request path, e.g.
 * `{ "/magento_version": "magento" }`. An empty pattern (or one carrying only
 * attributes such as `\;confidence:75`) means "the probe succeeded", because
 * the content script only records successful fetches.
 */
function testProbeMap(
  map: Record<string, string> | undefined,
  evidence: Record<string, string> | undefined,
): { conf: number; version: string } | null {
  if (!map || !evidence) return null;
  let best: { conf: number; version: string } | null = null;
  for (const [path, raw] of Object.entries(map)) {
    const value = evidence[path];
    if (value === undefined) continue;
    const compiled = compile(raw);
    const body = String(raw).split('\\;')[0];
    if (body !== '' && !exec(compiled, value)) continue;
    const result = {
      conf: compiled.confidence,
      version: body === '' ? compiled.version : resolveVersion(compiled, value),
    };
    if (!best || result.conf > best.conf) best = result;
  }
  return best;
}

/** Bounds shadow-root discovery so a huge/self-referential tree cannot stall a scan. */
export const MAX_DOM_NODES = 25_000;
export const MAX_SHADOW_ROOTS = 100;
/** Cap matches per selector across roots; dataset rules only need presence. */
export const MAX_DOM_MATCHES = 5_000;

/**
 * Collect `document` plus every reachable open shadow root, in breadth-first
 * order. Light DOM is walked first so ordinary pages keep identical behavior.
 * Closed shadow roots are intentionally invisible and simply skipped.
 */
export function collectDomRoots(): Array<Document | ShadowRoot> {
  if (typeof document === 'undefined') return [];
  const roots: Array<Document | ShadowRoot> = [document];
  const pending: Array<Document | ShadowRoot> = [document];
  let visited = 0;
  while (pending.length && roots.length <= MAX_SHADOW_ROOTS) {
    const root = pending.shift()!;
    let walker: TreeWalker;
    try {
      walker = document.createTreeWalker(root as unknown as Node, 0x1 /* SHOW_ELEMENT */);
    } catch {
      continue;
    }
    let node = walker.nextNode();
    while (node && visited < MAX_DOM_NODES) {
      visited += 1;
      const shadow = (node as Element).shadowRoot;
      if (shadow) {
        roots.push(shadow);
        pending.push(shadow);
        if (roots.length > MAX_SHADOW_ROOTS) break;
      }
      node = walker.nextNode();
    }
    if (visited >= MAX_DOM_NODES) break;
  }
  return roots;
}

function queryRoots(roots: Array<Document | ShadowRoot>, selector: string): Element[] {
  const matches: Element[] = [];
  for (const root of roots) {
    let list: NodeListOf<Element>;
    try {
      list = root.querySelectorAll(selector);
    } catch {
      // Invalid selector for this root; keep checking the remaining roots.
      continue;
    }
    for (let index = 0; index < list.length && matches.length < MAX_DOM_MATCHES; index += 1) {
      const node = list[index];
      if (node) matches.push(node);
    }
    if (matches.length >= MAX_DOM_MATCHES) return matches;
  }
  return matches;
}

/** First matching element across the document and its open shadow roots. */
function queryFirstRoot(roots: Array<Document | ShadowRoot>, selector: string): Element | null {
  for (const root of roots) {
    try {
      const node = root.querySelector(selector);
      if (node) return node;
    } catch {
      // Invalid selector for this root; keep checking the remaining roots.
    }
  }
  return null;
}

/**
 * A conservative token index of the current DOM. It is used only to prove that
 * a selector *cannot* match; anything it cannot parse is treated as possible
 * and falls through to the real selector engine. This keeps detection
 * semantics identical while skipping the vast majority of dataset selectors,
 * which are simple `tag[attr*=value]` requirements that miss on a given page.
 */
export interface DomAttrValues {
  /** All values joined with NUL; NUL cannot appear in HTML attribute values. */
  raw: string;
  lower: string;
}

export interface DomTagIndex {
  classes: Set<string>;
  attrs: Map<string, DomAttrValues>;
}

export interface DomSelectorIndex {
  /** Too large/unusual to index safely; every selector is treated as possible. */
  disabled: boolean;
  tags: Set<string>;
  ids: Set<string>;
  classes: Set<string>;
  attrNames: Set<string>;
  byTag: Map<string, DomTagIndex>;
}

const MAX_DOM_INDEX_NODES = 60_000;
const MAX_DOM_INDEX_VALUE_CHARS = 8_000_000;
const NUL = '\u0000';

function emptyDomSelectorIndex(disabled: boolean): DomSelectorIndex {
  return {
    disabled,
    tags: new Set(),
    ids: new Set(),
    classes: new Set(),
    attrNames: new Set(),
    byTag: new Map(),
  };
}

/**
 * Collect a compact index over every element in `roots` in one pass. If the
 * document is unusually large the index disables itself instead of paying an
 * unbounded memory cost; callers then fall back to selector-engine queries.
 */
export function buildDomSelectorIndex(roots: Array<Document | ShadowRoot>): DomSelectorIndex {
  const index = emptyDomSelectorIndex(false);
  const parts = new Map<string, Map<string, { raw: string[]; lower: string[] }>>();
  const tagClasses = new Map<string, Set<string>>();
  let nodes = 0;
  let valueChars = 0;

  for (const root of roots) {
    let elements: NodeListOf<Element>;
    try {
      elements = root.querySelectorAll('*');
    } catch {
      continue;
    }
    for (let elementIndex = 0; elementIndex < elements.length; elementIndex += 1) {
      const element = elements[elementIndex];
      if (!element) continue;
      nodes += 1;
      if (nodes > MAX_DOM_INDEX_NODES) return emptyDomSelectorIndex(true);
      const tag = element.tagName.toLowerCase();
      index.tags.add(tag);
      if (element.id) index.ids.add(element.id);
      let classes = tagClasses.get(tag);
      if (!classes) {
        classes = new Set<string>();
        tagClasses.set(tag, classes);
      }
      let attrs = parts.get(tag);
      if (!attrs) {
        attrs = new Map();
        parts.set(tag, attrs);
      }
      const classValue = element.getAttribute('class');
      if (classValue) {
        for (const token of classValue.split(/\s+/)) {
          if (!token) continue;
          index.classes.add(token);
          classes.add(token);
        }
      }
      const attributeList = element.attributes;
      for (let a = 0; a < attributeList.length; a += 1) {
        const attribute = attributeList.item(a);
        if (!attribute) continue;
        const name = attribute.name.toLowerCase();
        index.attrNames.add(name);
        let values = attrs.get(name);
        if (!values) {
          values = { raw: [], lower: [] };
          attrs.set(name, values);
        }
        const value = attribute.value;
        valueChars += value.length;
        if (valueChars > MAX_DOM_INDEX_VALUE_CHARS) return emptyDomSelectorIndex(true);
        values.raw.push(value);
        values.lower.push(value.toLowerCase());
      }
    }
  }

  for (const [tag, attrs] of parts) {
    const tagIndex: DomTagIndex = {
      classes: tagClasses.get(tag) ?? new Set<string>(),
      attrs: new Map(),
    };
    for (const [name, values] of attrs) {
      tagIndex.attrs.set(name, {
        raw: values.raw.join(NUL),
        lower: values.lower.join(NUL),
      });
    }
    index.byTag.set(tag, tagIndex);
  }
  return index;
}

function isIdentChar(char: string): boolean {
  return /[\w-]/.test(char);
}

function findBalanced(source: string, start: number, open: string, close: string): number {
  let depth = 1;
  let quote: string | null = null;
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * Split on top-level separators while respecting `[attribute]` brackets and
 * quoted values. Returns `null` for unbalanced input (treated as unparseable).
 */
function splitTopLevel(source: string, isSeparator: (char: string) => boolean): string[] | null {
  const out: string[] = [];
  let current = '';
  let depth = 0;
  let quote: string | null = null;
  for (const char of source) {
    if (quote) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '[') {
      depth += 1;
      current += char;
      continue;
    }
    if (char === ']') {
      depth -= 1;
      if (depth < 0) return null;
      current += char;
      continue;
    }
    if (depth === 0 && isSeparator(char)) {
      if (current) out.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (quote || depth !== 0) return null;
  if (current) out.push(current);
  return out;
}

/**
 * Remove pseudo-classes/arguments that add no required DOM token. `:not`,
 * `:has`, `:is` and `:where` are left to the selector engine (unparseable) so a
 * prefilter can never discard a selector that could match.
 */
function stripNonRequiredPseudos(source: string): string | null {
  let out = '';
  let depth = 0;
  let quote: string | null = null;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (quote) {
      out += char;
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === '[') {
      depth += 1;
      out += char;
      index += 1;
      continue;
    }
    if (char === ']') {
      if (depth === 0) return null;
      depth -= 1;
      out += char;
      index += 1;
      continue;
    }
    if (depth > 0) {
      // Attribute values may contain `:` (for example a URL); keep them intact.
      out += char;
      index += 1;
      continue;
    }
    if (char !== ':') {
      out += char;
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < source.length && isIdentChar(source[end])) end += 1;
    if (end === index + 1) return null; // `::pseudo-element`
    const name = source.slice(index + 1, end).toLowerCase();
    let hasArguments = false;
    if (source[end] === '(') {
      const close = findBalanced(source, end, '(', ')');
      if (close < 0) return null;
      hasArguments = true;
      end = close + 1;
    }
    if (hasArguments && (name === 'not' || name === 'has' || name === 'is' || name === 'where')) {
      // These carry their own required selector tokens; leave them to the engine.
      return null;
    }
    index = end;
  }
  if (quote || depth !== 0) return null;
  return out;
}

interface DomCondition {
  kind: 'tag' | 'class' | 'id' | 'attr';
  value: string;
  /** Attribute operator, or null for an existence check. */
  op?: string | null;
  /** Attribute value (already unquoted). */
  attrValue?: string | null;
  /** Attribute selector `i`/`s` flag. */
  flag?: string;
}

interface ParsedDomCompound {
  tag: string | null;
  conditions: DomCondition[];
}

const DOM_ATTRIBUTE_CONDITION =
  /^\[\s*([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+?)))?\s*([is])?\s*\]$/;

function parseDomCompound(compound: string): ParsedDomCompound | null {
  let tag: string | null = null;
  const conditions: DomCondition[] = [];
  let index = 0;
  while (index < compound.length) {
    const char = compound[index];
    if (char === '*') {
      index += 1;
      continue;
    }
    if (char === '.' || char === '#') {
      let end = index + 1;
      while (end < compound.length && isIdentChar(compound[end])) end += 1;
      if (end === index + 1) return null;
      conditions.push({
        kind: char === '.' ? 'class' : 'id',
        value: compound.slice(index + 1, end),
      });
      index = end;
      continue;
    }
    if (char === '[') {
      const close = findBalanced(compound, index, '[', ']');
      if (close < 0) return null;
      const match = DOM_ATTRIBUTE_CONDITION.exec(compound.slice(index, close + 1));
      if (!match) return null;
      conditions.push({
        kind: 'attr',
        value: match[1].toLowerCase(),
        op: match[2] || null,
        attrValue: match[3] ?? match[4] ?? match[5] ?? null,
        flag: match[6] || '',
      });
      index = close + 1;
      continue;
    }
    if (/[A-Za-z]/.test(char)) {
      if (tag !== null) return null;
      let end = index;
      while (end < compound.length && isIdentChar(compound[end])) end += 1;
      tag = compound.slice(index, end).toLowerCase();
      index = end;
      continue;
    }
    // Escapes, namespaces and other syntax are left to the selector engine.
    return null;
  }
  return tag || conditions.length ? { tag, conditions } : null;
}

/** Joined-string matching never produces a false negative: it may over-match. */
function joinedValueMatches(haystack: string, op: string, needle: string): boolean {
  switch (op) {
    case '*=':
      return haystack.includes(needle);
    case '^=':
      return haystack.startsWith(needle) || haystack.includes(NUL + needle);
    case '$=':
      return haystack.endsWith(needle) || haystack.includes(needle + NUL);
    case '=':
      return (
        haystack === needle ||
        haystack.includes(NUL + needle + NUL) ||
        haystack.startsWith(needle + NUL) ||
        haystack.endsWith(NUL + needle)
      );
    default:
      // `~=` and `|=` are rare; refusing to reject on their value is safe.
      return true;
  }
}

function attributeCouldMatch(
  tag: string | null,
  condition: DomCondition,
  index: DomSelectorIndex,
): boolean {
  if (!index.attrNames.has(condition.value)) return false;
  if (!condition.op) {
    if (tag) return !!index.byTag.get(tag)?.attrs.has(condition.value);
    return true;
  }
  if (condition.op === '~=' || condition.op === '|=') return true;
  if (condition.attrValue === null || condition.attrValue === undefined) return true;
  const caseInsensitive = condition.flag !== 's';
  const needle = caseInsensitive ? condition.attrValue.toLowerCase() : condition.attrValue;
  const records = tag ? [index.byTag.get(tag)] : Array.from(index.byTag.values());
  for (const record of records) {
    if (!record) continue;
    const entry = record.attrs.get(condition.value);
    if (!entry) continue;
    const haystack = caseInsensitive ? entry.lower : entry.raw;
    if (joinedValueMatches(haystack, condition.op, needle)) return true;
  }
  return false;
}

function compoundCouldMatch(compound: ParsedDomCompound, index: DomSelectorIndex): boolean {
  if (compound.tag && !index.tags.has(compound.tag)) return false;
  for (const condition of compound.conditions) {
    if (condition.kind === 'tag') {
      if (!index.tags.has(condition.value)) return false;
    } else if (condition.kind === 'id') {
      if (!index.ids.has(condition.value)) return false;
    } else if (condition.kind === 'class') {
      if (!index.classes.has(condition.value)) return false;
    } else if (!attributeCouldMatch(compound.tag, condition, index)) {
      return false;
    }
  }
  return true;
}

/**
 * Conservative prefilter: returns `false` only when the selector provably
 * cannot match any element in the indexed roots. `true` means "unknown or
 * possible", so the real selector engine still runs.
 */
export function selectorCouldMatch(selector: string, index: DomSelectorIndex): boolean {
  if (index.disabled || !selector) return true;
  // Escaped identifiers and namespaces are not parsed; never reject them.
  if (selector.includes('\\')) return true;
  const alternatives = splitTopLevel(selector, (char) => char === ',');
  if (!alternatives || !alternatives.length) return true;
  let parsedAny = false;
  let allImpossible = true;
  for (const alternative of alternatives) {
    const cleaned = stripNonRequiredPseudos(alternative.trim());
    if (cleaned === null) return true;
    const compounds = splitTopLevel(
      cleaned,
      (char) =>
        char === ' ' ||
        char === '\t' ||
        char === '\n' ||
        char === '>' ||
        char === '+' ||
        char === '~',
    );
    if (!compounds || !compounds.length) return true;
    const parsed: ParsedDomCompound[] = [];
    for (const compound of compounds) {
      const one = parseDomCompound(compound);
      if (!one) return true;
      parsed.push(one);
    }
    if (!parsed.length) return true;
    parsedAny = true;
    if (parsed.every((compound) => compoundCouldMatch(compound, index))) {
      allImpossible = false;
    }
  }
  if (!parsedAny) return true;
  return !allImpossible;
}

/**
 * What a `dom` descriptor needs from the DOM:
 * - `existence`: presence only -> `querySelector` and stop at the first hit.
 * - `nodes`: text/attribute/property checks -> `querySelectorAll` once.
 * - `none`: the descriptor has no actionable field (nothing to evaluate).
 */
type DomDescriptorPlan = 'existence' | 'nodes' | 'none';

function descriptorNeedsNodes(record: Record<string, unknown>): boolean {
  return record.text !== undefined || !!record.attributes || !!record.properties;
}

function planDomDescriptor(descriptor: unknown): DomDescriptorPlan {
  if (descriptor === undefined || descriptor === null || typeof descriptor === 'string') {
    return 'existence';
  }
  const list = Array.isArray(descriptor) ? descriptor : [descriptor];
  let needsNodes = false;
  let hasExistence = false;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (descriptorNeedsNodes(record)) needsNodes = true;
    if ('exists' in record && record.exists !== false) hasExistence = true;
  }
  return needsNodes ? 'nodes' : hasExistence ? 'existence' : 'none';
}

/** A 100-confidence result with a version can no longer be improved. */
function isDomResultFinal(result: { conf: number; version: string } | null): boolean {
  return !!result && result.conf >= 100 && !!result.version;
}

function testDom(
  dom: TechDef['dom'],
  roots: Array<Document | ShadowRoot>,
  index: DomSelectorIndex | null = null,
): { conf: number; version: string } | null {
  if (!dom) return null;
  let best: { conf: number; version: string } | null = null;

  /**
   * Evaluate one selector/descriptor pair. Existence-only descriptors ask
   * `querySelector` for the first hit; only text/attribute/property rules pay
   * for a materialized node list.
   */
  const check = (selector: string, descriptor: unknown) => {
    // Prove impossible selectors out of the way before touching the engine.
    if (index && !selectorCouldMatch(selector, index)) return;
    const plan = planDomDescriptor(descriptor);
    if (plan === 'none') return;

    if (plan === 'existence') {
      if (!queryFirstRoot(roots, selector)) return;
      if (typeof descriptor === 'string' || descriptor === undefined || descriptor === null) {
        // Plain selector form: confidence attributes on the string still
        // apply, but the version attribute was historically ignored here.
        const compiled = compile(descriptor || '');
        best = considerResult(best, { conf: compiled.confidence, version: '' });
        return;
      }
      const list = Array.isArray(descriptor) ? descriptor : [descriptor];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        if (!('exists' in record) || record.exists === false) continue;
        // `exists` may carry attributes instead of a regex, e.g.
        // `\;version:2` on Magento's script selector. The selector already
        // proved existence; parse the attributes but do not run a regex.
        const raw = typeof record.exists === 'string' ? record.exists : '';
        const compiled = compile(raw);
        best = considerResult(best, {
          conf: compiled.confidence,
          version: compiled.version || '',
        });
        if (isDomResultFinal(best)) return;
      }
      return;
    }

    const nodes = queryRoots(roots, selector);
    if (!nodes.length) return;
    const descriptors = Array.isArray(descriptor) ? descriptor : [descriptor];
    for (const desc of descriptors) {
      if (!desc || typeof desc !== 'object') continue;
      const record = desc as Record<string, unknown>;
      if ('exists' in record && record.exists !== false) {
        const raw = typeof record.exists === 'string' ? record.exists : '';
        const compiled = compile(raw);
        best = considerResult(best, {
          conf: compiled.confidence,
          version: compiled.version || '',
        });
        if (isDomResultFinal(best)) return;
      }
      if (record.text !== undefined) {
        const compiled = compile(record.text as string);
        for (const node of nodes) {
          const text = node.textContent || '';
          if (exec(compiled, text)) {
            best = considerResult(best, {
              conf: compiled.confidence,
              version: resolveVersion(compiled, text),
            });
            if (isDomResultFinal(best)) return;
          }
        }
      }
      if (record.attributes && typeof record.attributes === 'object') {
        for (const [attr, pattern] of Object.entries(record.attributes as Record<string, string>)) {
          const compiled = compile(pattern);
          for (const node of nodes) {
            // Attributes must come from getAttribute: reading a DOM property
            // (e.g. `style`) yields an object string such as
            // "[object CSSStyleDeclaration]" instead of the attribute value.
            const value = node.getAttribute(attr) || '';
            if (exec(compiled, value)) {
              best = considerResult(best, {
                conf: compiled.confidence,
                version: resolveVersion(compiled, value),
              });
              if (isDomResultFinal(best)) return;
            }
          }
        }
      }
      if (record.properties && typeof record.properties === 'object') {
        for (const [prop, pattern] of Object.entries(record.properties as Record<string, string>)) {
          const compiled = compile(pattern);
          for (const node of nodes) {
            const value = String((node as unknown as Record<string, unknown>)[prop] ?? '');
            if (exec(compiled, value)) {
              best = considerResult(best, {
                conf: compiled.confidence,
                version: resolveVersion(compiled, value),
              });
              if (isDomResultFinal(best)) return;
            }
          }
        }
      }
    }
  };

  if (typeof dom === 'string') {
    if ((!index || selectorCouldMatch(dom, index)) && queryFirstRoot(roots, dom)) {
      best = { conf: 100, version: '' };
    }
  } else if (Array.isArray(dom)) {
    for (const item of dom) {
      if (typeof item !== 'string') continue;
      check(item, undefined);
      if (isDomResultFinal(best)) break;
    }
  } else {
    for (const [selector, descriptor] of Object.entries(dom)) {
      check(selector, descriptor);
      if (isDomResultFinal(best)) break;
    }
  }
  return best;
}

/** Collect every normalized, non-dangerous JS path referenced by the dataset. */
export function collectJsPaths(db: TechDb): string[] {
  const paths = new Set<string>();
  for (const tech of Object.values(db.technologies)) {
    if (!tech.js) continue;
    for (const key of Object.keys(tech.js)) {
      if (!isSafeJsPath(key)) continue;
      const normalized = normalizeJsPath(key);
      if (normalized) paths.add(normalized);
    }
  }
  return Array.from(paths);
}

function parseTechRef(raw: string): { name: string; confidence: number; version: string } {
  const parts = String(raw).split('\\;');
  const name = parts[0].trim();
  let confidence = 100;
  let version = '';
  for (const part of parts.slice(1)) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const key = part.slice(0, idx);
    const value = part.slice(idx + 1);
    if (key === 'confidence') {
      const parsed = Number.parseInt(value, 10);
      if (Number.isFinite(parsed)) confidence = parsed;
    } else if (key === 'version') {
      version = value;
    }
  }
  return { name, confidence, version };
}

interface TechRelations {
  requires: string[];
  requiresCategory: number[];
}

const relationsCache = new WeakMap<TechDef, TechRelations>();

/**
 * Parse a technology's `requires`/`requiresCategory` once per dataset object.
 * The pruning loop below can visit the same technology on several passes; the
 * parsed refs never change for a static dataset.
 */
function techRelations(tech: TechDef): TechRelations {
  const cached = relationsCache.get(tech);
  if (cached) return cached;
  const relations: TechRelations = {
    requires: tech.requires
      ? asArray(tech.requires)
          .map((raw) => parseTechRef(raw).name)
          .filter(Boolean)
      : [],
    // Mirror the original truthiness check: a `0` requirement is ignored.
    requiresCategory: tech.requiresCategory ? asArray(tech.requiresCategory).map(Number) : [],
  };
  relationsCache.set(tech, relations);
  return relations;
}

/**
 * Confidence semantics: a technology keeps the highest confidence across its
 * evidence (never a sum), which is what the dataset expects. Excludes and
 * requires therefore avoid comparing raw insertion order: ties are broken by
 * evidence count and then dataset order so the same page always yields the
 * same winner instead of deleting both sides of a symmetric exclusion.
 */
function outranks(selfName: string, self: FoundTech, otherName: string, other: FoundTech): boolean {
  if (self.confidence !== other.confidence) return self.confidence > other.confidence;
  if (self.hits !== other.hits) return self.hits > other.hits;
  if (self.order !== other.order) return self.order < other.order;
  return selfName < otherName;
}

/** Per-technology DOM result, reusable until the caller invalidates the cache. */
export interface DomMatchEntry {
  confidence: number;
  version: string;
}

/**
 * Cache of `dom` evidence results keyed by technology name. The caller owns
 * invalidation: clear the map whenever the DOM may have changed (a
 * MutationObserver batch, SPA navigation or a new document).
 */
export type DomMatchCache = Map<string, DomMatchEntry | null>;

export interface DetectTechnologiesOptions {
  /** Reuse DOM results from an earlier scan of an unchanged document. */
  domCache?: DomMatchCache;
  /** Technologies evaluated between yields in `detectTechnologiesAsync`. */
  batchSize?: number;
  /** Target synchronous slice in milliseconds for `detectTechnologiesAsync`. */
  sliceMs?: number;
  /** Override the yield primitive (tests). Defaults to scheduler/MessageChannel/timeout. */
  yieldToMain?: () => Promise<void>;
  /**
   * Monotonic DOM mutation counter. When the document changes between yielded
   * slices, the selector prefilter is disabled for the rest of the scan rather
   * than risking a stale negative result.
   */
  domRevision?: () => number;
  /**
   * Pre-normalized page globals (see `normalizeJsEvidence`). Supplying this
   * lets a caller reuse the map across scans; when omitted it is built once
   * per scan, lazily, on the first technology with a `js` rule.
   */
  jsEvidence?: Map<string, string>;
}

interface ScanState {
  techNames: string[];
  orderOf: Map<string, number>;
  found: Map<string, FoundTech>;
  domCache?: DomMatchCache;
  /**
   * Normalized page globals, built once per scan (or supplied by the caller).
   * `null` until a technology actually reaches its `js` evidence.
   */
  normalizedJs: Map<string, string> | null;
  /** Collected lazily and shared by every technology with a `dom` rule. */
  domRoots: Array<Document | ShadowRoot> | null;
  /** Technologies that participate in an `excludes` relation. */
  involvedInExcludes: Set<string>;
  /** Cached "can any evidence pattern yield a version?" answers. */
  versionCapable: Map<string, boolean>;
  /** Selector prefilter index for `domRoots`; built on first DOM evaluation. */
  domIndex: DomSelectorIndex | null;
  /** Mutation revision observed when `domIndex` was built. */
  domIndexRevision: number;
  /** Set when the document changed mid-scan; prefiltering is then unsafe. */
  domIndexDisabled: boolean;
  domRevision?: () => number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/** Yield long enough for the browser to paint and run queued input. */
function defaultYieldToMain(): Promise<void> {
  // Timers are clamped (and heavily throttled in background tabs), which can
  // turn a 300ms scan into seconds. Prefer the scheduler API, then a
  // MessageChannel task, and fall back to a timeout in minimal environments.
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler && typeof scheduler.yield === 'function') return scheduler.yield();
  if (typeof MessageChannel === 'function') {
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(0);
    });
  }
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Whether a pattern can ever produce a non-empty version string. */
function declaresVersion(raw: unknown): boolean {
  if (typeof raw === 'string') return raw.includes('\\;version:');
  if (Array.isArray(raw)) return raw.some(declaresVersion);
  if (raw && typeof raw === 'object') return Object.values(raw).some(declaresVersion);
  return false;
}

function techCanProduceVersion(tech: TechDef): boolean {
  return (
    declaresVersion(tech.html) ||
    declaresVersion(tech.meta) ||
    declaresVersion(tech.scriptSrc) ||
    declaresVersion(tech.scripts) ||
    declaresVersion(tech.text) ||
    declaresVersion(tech.url) ||
    declaresVersion(tech.headers) ||
    declaresVersion(tech.cookies) ||
    declaresVersion(tech.js) ||
    declaresVersion(tech.xhr) ||
    declaresVersion(tech.css) ||
    declaresVersion(tech.probe) ||
    declaresVersion(tech.robots) ||
    declaresVersion(tech.resource) ||
    declaresVersion(tech.dom)
  );
}

function createScanState(db: TechDb, options: DetectTechnologiesOptions): ScanState {
  const techNames = Object.keys(db.technologies);
  const orderOf = new Map<string, number>();
  techNames.forEach((name, index) => orderOf.set(name, index));
  // Any technology named by an `excludes` rule can lose a mutual-exclusion tie
  // through its evidence-hit count, so those keep the full evaluation order.
  const involvedInExcludes = new Set<string>();
  for (const name of techNames) {
    const excludes = asArray(db.technologies[name]?.excludes);
    if (!excludes.length) continue;
    involvedInExcludes.add(name);
    for (const raw of excludes) {
      const target = parseTechRef(raw).name;
      if (target) involvedInExcludes.add(target);
    }
  }
  return {
    techNames,
    orderOf,
    found: new Map<string, FoundTech>(),
    domCache: options.domCache,
    normalizedJs: options.jsEvidence ?? null,
    domRoots: null,
    involvedInExcludes,
    versionCapable: new Map<string, boolean>(),
    domIndex: null,
    domIndexRevision: 0,
    domIndexDisabled: false,
    domRevision: options.domRevision,
  };
}

/**
 * Evaluate one technology. Evidence is read in dataset order and the highest
 * confidence wins, with versions filled from lower-confidence matches.
 *
 * Short-circuits:
 * - After a 100-confidence hit that already carries a version (or when no
 *   remaining evidence can yield one), later evidence cannot improve the
 *   result. This is only done for technologies outside every `excludes`
 *   relation, because `hits` is a mutual-exclusion tie-break.
 * - `dom` results are reused from `domCache` when the caller knows the DOM is
 *   unchanged; that only saves work and does not alter the result.
 */
function matchTechnology(
  name: string,
  tech: TechDef,
  evidence: TechEvidence,
  state: ScanState,
): Omit<FoundTech, 'order'> | null {
  let hit: { conf: number; version: string } | null = null;
  let hits = 0;
  const consider = (result: { conf: number; version: string } | null) => {
    if (!result) return;
    hits += 1;
    if (!hit || result.conf > hit.conf) {
      hit = { conf: result.conf, version: result.version || hit?.version || '' };
    } else if (!hit.version && result.version) {
      hit.version = result.version;
    }
  };

  const shortCircuitSafe = !state.involvedInExcludes.has(name);
  const canProduceVersion = (): boolean => {
    let cached = state.versionCapable.get(name);
    if (cached === undefined) {
      cached = techCanProduceVersion(tech);
      state.versionCapable.set(name, cached);
    }
    return cached;
  };
  /** True when no later evidence can change confidence or add a version. */
  const cannotImprove = (): boolean => {
    if (!shortCircuitSafe || !hit || hit.conf < 100) return false;
    return !!hit.version || !canProduceVersion();
  };
  const evaluate = (result: { conf: number; version: string } | null): boolean => {
    consider(result);
    return cannotImprove();
  };
  const finish = (): Omit<FoundTech, 'order'> | null =>
    hit
      ? {
          confidence: (hit as { conf: number; version: string }).conf,
          version: (hit as { conf: number; version: string }).version || '',
          hits,
        }
      : null;

  if (tech.html && evaluate(testOneToOne(tech.html, evidence.html))) return finish();
  if (tech.meta && evaluate(testMap(tech.meta, evidence.meta))) return finish();
  if (tech.scriptSrc && evaluate(testOneToMany(tech.scriptSrc, evidence.scriptSrcs || [])))
    return finish();
  if (tech.scripts && evaluate(testOneToMany(tech.scripts, evidence.inlineScripts || [])))
    return finish();
  if (tech.text && evaluate(testOneToOne(tech.text, evidence.text))) return finish();
  if (tech.url && evaluate(testOneToOne(tech.url, evidence.url))) return finish();
  if (tech.headers && evaluate(testMap(tech.headers, evidence.headers))) return finish();
  if (tech.cookies && evaluate(testCookieMap(tech.cookies, evidence))) return finish();
  if (tech.js) {
    const values = state.normalizedJs ?? (state.normalizedJs = normalizeJsEvidence(evidence.js));
    if (evaluate(testJsMap(preparedJsRules(tech.js), values))) return finish();
  }
  if (tech.xhr && evaluate(testOneToMany(tech.xhr, evidence.xhr || []))) return finish();
  if (tech.css && evaluate(testOneToMany(tech.css, evidence.css || []))) return finish();
  if (tech.probe && evaluate(testProbeMap(tech.probe, evidence.probe))) return finish();
  if (tech.robots && evaluate(testOneToMany(tech.robots, evidence.robots || []))) return finish();
  if (tech.resource && evaluate(testOneToMany(tech.resource, evidence.resource || [])))
    return finish();

  if (tech.dom) {
    const cache = state.domCache;
    const cached = !!cache && cache.has(name);
    // A decisive non-DOM hit makes the DOM result irrelevant. Reading it from
    // an existing cache entry is cheap, so only skip when nothing is cached.
    if (!cached && cannotImprove()) return finish();
    let domResult: { conf: number; version: string } | null;
    if (cached) {
      const entry = cache!.get(name) ?? null;
      domResult = entry ? { conf: entry.confidence, version: entry.version } : null;
    } else {
      const roots = state.domRoots ?? (state.domRoots = collectDomRoots());
      if (!roots.length) {
        // No document/shadow roots: no selector can match, and parsing the
        // dataset's selectors would be pure waste.
        domResult = null;
      } else {
        const revision = state.domRevision?.() ?? 0;
        if (!state.domIndex) {
          state.domIndex = buildDomSelectorIndex(roots);
          state.domIndexRevision = revision;
        } else if (
          !state.domIndexDisabled &&
          state.domRevision &&
          revision !== state.domIndexRevision
        ) {
          // The page mutated while we were yielding between batches. A negative
          // prefilter answer could now be stale, so fall back to real queries
          // for the remainder of this scan instead of rebuilding repeatedly.
          state.domIndexDisabled = true;
        }
        domResult = testDom(tech.dom, roots, state.domIndexDisabled ? null : state.domIndex);
      }
      cache?.set(
        name,
        domResult ? { confidence: domResult.conf, version: domResult.version } : null,
      );
    }
    consider(domResult);
  }

  return finish();
}

function finalizeDetections(
  db: TechDb,
  found: Map<string, FoundTech>,
  orderOf: Map<string, number>,
): TechDetection[] {
  // A `confidence:0` rule is a weak signal, not a detection: drop it before
  // excludes/implies/requires so it cannot delete or satisfy anything.
  for (const [name, info] of Array.from(found)) {
    if (info.confidence <= 0) found.delete(name);
  }

  const applyImplies = (): boolean => {
    let changed = false;
    for (const name of Array.from(found.keys())) {
      if (!found.has(name)) continue;
      const info = found.get(name)!;
      const tech = db.technologies[name];
      if (!tech?.implies) continue;
      for (const raw of asArray(tech.implies)) {
        const implied = parseTechRef(raw);
        if (!implied.name || implied.name === name) continue;
        if (!db.technologies[implied.name]) continue;
        const confidence = Math.min(info.confidence, implied.confidence);
        if (confidence <= 0) continue;
        const existing = found.get(implied.name);
        if (!existing) {
          found.set(implied.name, {
            confidence,
            version: implied.version,
            hits: 0,
            order: orderOf.get(implied.name) ?? Number.MAX_SAFE_INTEGER,
          });
          changed = true;
          continue;
        }
        if (confidence > existing.confidence) {
          existing.confidence = confidence;
          changed = true;
        }
        if (!existing.version && implied.version) {
          existing.version = implied.version;
          changed = true;
        }
      }
    }
    return changed;
  };

  const applyExcludes = (): boolean => {
    let changed = false;
    for (const name of Array.from(found.keys())) {
      if (!found.has(name)) continue;
      const tech = db.technologies[name];
      if (!tech?.excludes) continue;
      for (const raw of asArray(tech.excludes)) {
        const excluded = parseTechRef(raw).name;
        if (!excluded || excluded === name) continue;
        const other = found.get(excluded);
        const self = found.get(name);
        if (!other || !self) continue;
        const mutual = asArray(db.technologies[excluded]?.excludes).some(
          (entry) => parseTechRef(entry).name === name,
        );
        if (mutual) {
          // A <-> B at equal confidence used to delete both sides. Pick one
          // deterministically: more evidence, then dataset order.
          if (outranks(name, self, excluded, other)) found.delete(excluded);
          else found.delete(name);
          changed = true;
          break;
        }
        // One-way exclusion: the excluder wins ties, as in the dataset model.
        if (self.confidence >= other.confidence) {
          found.delete(excluded);
          changed = true;
        }
      }
    }
    return changed;
  };

  while (applyImplies()) {
    // Close the implication chain first; excludes run afterwards so implied
    // technologies can participate in exclusions.
  }
  while (applyExcludes()) {
    // Fixed point: resolving one pair can expose another exclusion.
  }

  // Requirements are pruned iteratively: a chain such as
  // Animation Addons -> Elementor -> WordPress must disappear from the leaf up
  // when WordPress is absent, even though Elementor is present on the first pass.
  let pruned = true;
  while (pruned) {
    pruned = false;
    // Categories present in the candidate set. Computed at most once per pass:
    // any deletion sets `pruned` and forces another pass, so the fixed point is
    // unchanged while a page with thousands of detections avoids rebuilding the
    // same set for every technology that declares `requiresCategory`.
    let presentCategories: Set<number> | null = null;
    for (const name of Array.from(found.keys())) {
      if (!found.has(name)) continue;
      const tech = db.technologies[name];
      if (!tech) {
        found.delete(name);
        pruned = true;
        continue;
      }
      const relations = techRelations(tech);
      if (relations.requires.length) {
        if (!relations.requires.every((req) => found.has(req))) {
          found.delete(name);
          pruned = true;
          continue;
        }
      }
      if (relations.requiresCategory.length) {
        if (!presentCategories) {
          presentCategories = new Set<number>();
          for (const otherName of found.keys()) {
            for (const cat of db.technologies[otherName]?.cats || []) presentCategories.add(cat);
          }
        }
        if (!relations.requiresCategory.every((cat) => presentCategories!.has(cat))) {
          found.delete(name);
          pruned = true;
        }
      }
    }
  }

  const final: TechDetection[] = [];
  for (const [name, info] of found) {
    const tech = db.technologies[name];
    if (!tech) continue;
    if (info.confidence <= 0) continue;
    const categories = (tech.cats || [])
      .map((id) => db.categories[String(id)]?.name)
      .filter(Boolean) as string[];
    final.push({
      name,
      confidence: info.confidence,
      version: info.version || undefined,
      categories,
      description: tech.description,
      website: tech.website,
      icon: tech.icon,
    });
  }

  final.sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));
  return final.slice(0, 200);
}

export function detectTechnologies(
  db: TechDb,
  evidence: TechEvidence,
  options: DetectTechnologiesOptions = {},
): TechDetection[] {
  const state = createScanState(db, options);
  for (const name of state.techNames) {
    const tech = db.technologies[name];
    if (!tech || tech.hidden) continue;
    const match = matchTechnology(name, tech, evidence, state);
    if (match) state.found.set(name, { ...match, order: state.orderOf.get(name) ?? 0 });
  }
  return finalizeDetections(db, state.found, state.orderOf);
}

/**
 * Async variant of `detectTechnologies` that yields between technology batches
 * and whenever a slice exceeds `sliceMs`. The awaited result is identical to
 * the synchronous variant; callers can keep the main thread responsive without
 * changing detection order or output.
 */
export async function detectTechnologiesAsync(
  db: TechDb,
  evidence: TechEvidence,
  options: DetectTechnologiesOptions = {},
): Promise<TechDetection[]> {
  const state = createScanState(db, options);
  const batchSize = Math.max(1, options.batchSize ?? 250);
  const sliceMs = Math.max(1, options.sliceMs ?? 8);
  const yieldToMain = options.yieldToMain ?? defaultYieldToMain;
  let sliceStart = nowMs();
  for (let index = 0; index < state.techNames.length; index += 1) {
    const name = state.techNames[index];
    const tech = db.technologies[name];
    if (tech && !tech.hidden) {
      const match = matchTechnology(name, tech, evidence, state);
      if (match) state.found.set(name, { ...match, order: state.orderOf.get(name) ?? 0 });
    }
    const batchBoundary = (index + 1) % batchSize === 0;
    // Checking the clock every 8 technologies bounds a slice even when one
    // batch is unusually DOM-heavy.
    const sliceExceeded = (index & 7) === 7 && nowMs() - sliceStart >= sliceMs;
    if (batchBoundary || sliceExceeded) {
      await yieldToMain();
      sliceStart = nowMs();
    }
  }
  return finalizeDetections(db, state.found, state.orderOf);
}
