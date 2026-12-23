import type { ScriptMeta } from './types';

export const MAX_TRACKED_SCRIPTS = 5000;
export const MAX_SCRIPT_CACHE_BYTES = 32 * 1024 * 1024;
/** Hard cap on one full script source fetched/retained by debugger tools. */
export const MAX_SCRIPT_SOURCE_BYTES = 16 * 1024 * 1024;
export const MAX_SEARCH_REGEX_LENGTH = 512;
export const MAX_SEARCH_LITERAL_LENGTH = 4096;
export const DEFAULT_SEARCH_TOTAL_BYTES = 32 * 1024 * 1024;
export const DEFAULT_SEARCH_TIME_MS = 5000;
export const MAX_SEARCH_SCRIPTS = 1000;
export const MAX_SCRIPT_CACHE_ENTRIES = 2000;
export const MAX_SEARCH_SCRIPT_BYTES = 8 * 1024 * 1024;
export const DEFAULT_SCRIPT_LIST_LIMIT = 100;
export const MAX_SCRIPT_LIST_LIMIT = 500;
export const DEFAULT_SCRIPT_SEARCH_LIMIT = 50;
export const MAX_SCRIPT_SEARCH_LIMIT = 500;
export const DEFAULT_SCRIPT_MAX_MATCHES = 2000;
export const MAX_SCRIPT_MAX_MATCHES = 5000;

/** UTF-8 byte length without allocating a copy of large sources. */
export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Small byte-bounded LRU cache for script sources. Metadata is tracked
 * separately; sources are fetched lazily via Debugger.getScriptSource only
 * when search/get/save needs them.
 */
export class ScriptSourceCache {
  private entries = new Map<string, { source: string; bytes: number }>();
  private totalBytes = 0;

  constructor(
    private readonly maxBytes: number = MAX_SCRIPT_CACHE_BYTES,
    private readonly maxEntries: number = MAX_SCRIPT_CACHE_ENTRIES,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  has(scriptId: string): boolean {
    return this.entries.has(scriptId);
  }

  get(scriptId: string): string | undefined {
    const entry = this.entries.get(scriptId);
    if (!entry) return undefined;
    // Refresh recency (Map preserves insertion order).
    this.entries.delete(scriptId);
    this.entries.set(scriptId, entry);
    return entry.source;
  }

  /** Store a source if it fits the byte cap. Returns whether it was cached. */
  set(scriptId: string, source: string): boolean {
    const existing = this.entries.get(scriptId);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.entries.delete(scriptId);
    }
    const bytes = utf8Bytes(source);
    if (bytes > this.maxBytes) return false;
    this.entries.set(scriptId, { source, bytes });
    this.totalBytes += bytes;
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) this.totalBytes -= oldest.bytes;
    }
    return true;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

export function normalizeScriptMeta(params: any, parsedAt: number = Date.now()): ScriptMeta {
  const meta: ScriptMeta = {
    scriptId: String(params?.scriptId ?? ''),
    url: typeof params?.url === 'string' ? params.url : '',
    startLine: Number.isFinite(params?.startLine) ? Number(params.startLine) : 0,
    startColumn: Number.isFinite(params?.startColumn) ? Number(params.startColumn) : 0,
    endLine: Number.isFinite(params?.endLine) ? Number(params.endLine) : 0,
    endColumn: Number.isFinite(params?.endColumn) ? Number(params.endColumn) : 0,
    parsedAt,
  };
  if (Number.isFinite(params?.executionContextId)) {
    meta.executionContextId = Number(params.executionContextId);
  }
  if (typeof params?.hash === 'string') meta.hash = params.hash;
  if (Number.isFinite(params?.length)) meta.length = Number(params.length);
  if (typeof params?.sourceMapURL === 'string') meta.sourceMapURL = params.sourceMapURL;
  if (params?.isModule === true) meta.isModule = true;
  if (params?.isLiveEdit === true) meta.isLiveEdit = true;
  if (typeof params?.embedderName === 'string') meta.embedderName = params.embedderName;
  return meta;
}

/**
 * Reject obviously unsafe user regexes before compiling/executing them.
 * Returns a reason string when rejected, or null when the pattern is allowed.
 *
 * Keyed to the classic ReDoS shapes: overly long patterns and nested
 * quantifiers such as `(a+)+`, `(.*)*`, `(?:a*)+` or overlapping quantified
 * alternation like `(a|aa)+`. Normal patterns (`foo.*bar`, `fn\s+\w+`)
 * remain accepted.
 */
export function checkSearchRegexSafety(source: string): string | null {
  if (typeof source !== 'string') return 'pattern must be a string';
  if (source.length > MAX_SEARCH_REGEX_LENGTH) {
    return `pattern length ${source.length} exceeds the ${MAX_SEARCH_REGEX_LENGTH}-character limit`;
  }
  interface GroupFrame {
    hasQuantifier: boolean;
    branches: string[];
    currentBranch: string;
  }
  const stack: GroupFrame[] = [];
  let inClass = false;
  let escaped = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      if (stack.length) stack[stack.length - 1].currentBranch += '\\' + ch;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (stack.length) stack[stack.length - 1].currentBranch += ch;
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      if (stack.length) stack[stack.length - 1].currentBranch += ch;
      continue;
    }
    if (ch === '(') {
      if (stack.length) stack[stack.length - 1].currentBranch += ch;
      stack.push({ hasQuantifier: false, branches: [], currentBranch: '' });
      continue;
    }
    if (ch === '|') {
      if (stack.length) {
        const frame = stack[stack.length - 1];
        frame.branches.push(frame.currentBranch);
        frame.currentBranch = '';
      }
      continue;
    }
    if (ch === ')') {
      const closed = stack.pop();
      const next = source[i + 1];
      const nextQuant = next === '+' || next === '*' || next === '{';
      if (closed) {
        closed.branches.push(closed.currentBranch);
        if (nextQuant && closed.hasQuantifier) {
          return 'nested quantifiers are not allowed (catastrophic backtracking risk)';
        }
        if (nextQuant && closed.branches.length > 1) {
          const branches = closed.branches.map((branch) => branch.trim());
          for (let a = 0; a < branches.length; a += 1) {
            for (let b = 0; b < branches.length; b += 1) {
              if (a === b) continue;
              if (
                branches[a] === branches[b] ||
                (branches[a] && branches[b].startsWith(branches[a]))
              ) {
                return 'overlapping quantified alternation is not allowed (catastrophic backtracking risk)';
              }
            }
          }
        }
        if (stack.length) {
          const parent = stack[stack.length - 1];
          if (closed.hasQuantifier) parent.hasQuantifier = true;
          if (closed.currentBranch) parent.currentBranch += `(${closed.currentBranch})`;
        }
      }
      if (nextQuant && stack.length) stack[stack.length - 1].hasQuantifier = true;
      continue;
    }
    // Track quantifiers inside the current group.
    if (ch === '+' || ch === '*' || ch === '{') {
      if (stack.length) stack[stack.length - 1].hasQuantifier = true;
    }
    if (stack.length) stack[stack.length - 1].currentBranch += ch;
  }
  return null;
}

export function matchesScriptUrl(
  url: string,
  needle: string | undefined,
  regex: boolean | undefined,
): boolean {
  if (!needle) return true;
  if (regex) {
    const unsafe = checkSearchRegexSafety(needle);
    if (unsafe) throw new Error(`Invalid or unsafe URL regex: ${unsafe}`);
    try {
      return new RegExp(needle, 'i').test(url);
    } catch {
      return url.toLowerCase().includes(needle.toLowerCase());
    }
  }
  return url.toLowerCase().includes(needle.toLowerCase());
}

export class ScriptRegistry {
  private scripts = new Map<string, ScriptMeta>();
  private readonly maxTracked: number;

  constructor(maxTracked: number = MAX_TRACKED_SCRIPTS) {
    this.maxTracked = maxTracked;
  }

  get size(): number {
    return this.scripts.size;
  }

  record(params: any): ScriptMeta {
    const meta = normalizeScriptMeta(params);
    if (!meta.scriptId) return meta;
    if (this.scripts.has(meta.scriptId)) this.scripts.delete(meta.scriptId);
    this.scripts.set(meta.scriptId, meta);
    while (this.scripts.size > this.maxTracked) {
      const oldestKey = this.scripts.keys().next().value as string | undefined;
      if (oldestKey === undefined) break;
      this.scripts.delete(oldestKey);
    }
    return meta;
  }

  get(scriptId: string): ScriptMeta | undefined {
    return this.scripts.get(scriptId);
  }

  values(): ScriptMeta[] {
    return Array.from(this.scripts.values());
  }

  clear(): void {
    this.scripts.clear();
  }

  list(options: { urlContains?: string; regex?: boolean; offset?: number; limit?: number }): {
    scripts: ScriptMeta[];
    total: number;
    offset: number;
    limit: number;
    hasMore: boolean;
  } {
    const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
    const requestedLimit = Number(options.limit);
    const limit = Number.isFinite(requestedLimit)
      ? Math.max(1, Math.min(MAX_SCRIPT_LIST_LIMIT, Math.floor(requestedLimit)))
      : DEFAULT_SCRIPT_LIST_LIMIT;
    const all = this.values().filter((meta) =>
      matchesScriptUrl(meta.url, options.urlContains, options.regex),
    );
    const slice = all.slice(offset, offset + limit);
    return {
      scripts: slice,
      total: all.length,
      offset,
      limit,
      hasMore: offset + slice.length < all.length,
    };
  }

  /**
   * Resolve a script by exact URL first, then case-insensitive substring,
   * preferring the most recently parsed match.
   */
  findByUrl(text: string): ScriptMeta | undefined {
    const needle = text.trim();
    if (!needle) return undefined;
    let exact: ScriptMeta | undefined;
    let includes: ScriptMeta | undefined;
    for (const meta of this.scripts.values()) {
      if (meta.url === needle) exact = meta;
      else if (meta.url.toLowerCase().includes(needle.toLowerCase())) includes = meta;
    }
    return exact ?? includes;
  }
}

export interface ScriptSearchMatch {
  scriptId: string;
  url: string;
  /** 0-based CDP line/column plus 1-based convenience values. */
  lineNumber: number;
  columnNumber: number;
  line: number;
  column: number;
  preview: string;
}

export function compileScriptSearchRegex(
  query: string,
  options: { literal?: boolean; ignoreCase?: boolean } = {},
): RegExp {
  if (options.literal) {
    if (typeof query !== 'string') throw new Error('Invalid search query');
    if (query.length > MAX_SEARCH_LITERAL_LENGTH) {
      throw new Error(
        `Invalid search query: length ${query.length} exceeds the ${MAX_SEARCH_LITERAL_LENGTH}-character limit`,
      );
    }
    const source = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = options.ignoreCase ? 'gi' : 'g';
    return new RegExp(source, flags);
  }
  const unsafe = checkSearchRegexSafety(query);
  if (unsafe) throw new Error(`Invalid or unsafe search regex: ${unsafe}`);
  const flags = options.ignoreCase ? 'gi' : 'g';
  try {
    return new RegExp(query, flags);
  } catch (error: any) {
    throw new Error(`Invalid search regex: ${error?.message ?? String(error)}`);
  }
}

/** Offsets where each line starts (index 0 always included). */
export function getLineStarts(source: string): number[] {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** Resolve a character offset to 0-based line/column using a line-start table. */
export function offsetToLineColumn(
  lineStarts: number[],
  offset: number,
): { lineNumber: number; columnNumber: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { lineNumber: lo, columnNumber: Math.max(0, offset - lineStarts[lo]) };
}

function linePreview(
  source: string,
  lineStarts: number[],
  lineNumber: number,
  maxChars = 240,
): string {
  const start = lineStarts[lineNumber] ?? 0;
  const next = lineStarts[lineNumber + 1];
  let end = next === undefined ? source.length : next - 1;
  if (end > start && source.charCodeAt(end - 1) === 13) end -= 1;
  let lineText = source.slice(start, end).trim();
  if (lineText.length > maxChars) lineText = `${lineText.slice(0, maxChars - 1)}…`;
  return lineText;
}

/**
 * Search one source string. `regex` must be global; its lastIndex is reset per
 * call. Zero-length matches advance by one code unit to avoid infinite loops.
 */
export function searchSource(
  source: string,
  regex: RegExp,
  meta: Pick<ScriptMeta, 'scriptId' | 'url'>,
  options: {
    maxMatches?: number;
    startOffset?: number;
    /** Absolute epoch-ms deadline; search stops with timedOut=true past it. */
    deadline?: number;
  } = {},
): { matches: ScriptSearchMatch[]; totalFound: number; truncated: boolean; timedOut?: boolean } {
  const unsafe = checkSearchRegexSafety(regex.source);
  if (unsafe) throw new Error(`Invalid or unsafe search regex: ${unsafe}`);
  const maxMatches = Math.max(1, options.maxMatches ?? DEFAULT_SCRIPT_MAX_MATCHES);
  const lineStarts = getLineStarts(source);
  const matches: ScriptSearchMatch[] = [];
  let totalFound = 0;
  let truncated = false;
  let timedOut = false;
  const startOffset = Math.max(0, options.startOffset ?? 0);
  regex.lastIndex = startOffset;
  let guard = 0;
  while (true) {
    if (options.deadline !== undefined && guard % 128 === 0 && Date.now() > options.deadline) {
      truncated = true;
      timedOut = true;
      break;
    }
    const match = regex.exec(source);
    if (!match) break;
    guard += 1;
    if (guard > maxMatches * 10 + 1000) {
      truncated = true;
      break;
    }
    totalFound += 1;
    if (matches.length < maxMatches) {
      const offset = match.index;
      const { lineNumber, columnNumber } = offsetToLineColumn(lineStarts, offset);
      matches.push({
        scriptId: meta.scriptId,
        url: meta.url,
        lineNumber,
        columnNumber,
        line: lineNumber + 1,
        column: columnNumber + 1,
        preview: linePreview(source, lineStarts, lineNumber),
      });
    } else {
      truncated = true;
      break;
    }
    if (match[0].length === 0) {
      if (regex.lastIndex >= source.length) break;
      regex.lastIndex += 1;
    }
  }
  return { matches, totalFound, truncated, ...(timedOut ? { timedOut: true } : {}) };
}

export interface ScriptSearchParams {
  query: string;
  literal?: boolean;
  ignoreCase?: boolean;
  scriptId?: string;
  urlContains?: string;
  urlRegex?: boolean;
  offset?: number;
  limit?: number;
  maxMatches?: number;
  /** Aggregate scan budget over all candidate scripts (internal/test tuning). */
  maxTotalBytes?: number;
  /** Wall-clock budget for one search call in ms (internal/test tuning). */
  maxTimeMs?: number;
  /** Max candidate scripts attempted in one search call (internal/test tuning). */
  maxScripts?: number;
}

export interface ScriptSearchSkipped {
  scriptId: string;
  url: string;
  reason: 'too_large' | 'fetch_failed';
}

export interface ScriptSearchOutcome {
  matches: ScriptSearchMatch[];
  totalMatches: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  truncated: boolean;
  scannedScripts: number;
  skippedScripts: number;
  skipped: ScriptSearchSkipped[];
  /** Set when a byte/time/script-count budget truncated the scan. */
  budgetExceeded?: 'total_bytes' | 'time' | 'script_count';
}

export async function searchScripts(
  registry: ScriptRegistry,
  fetchSource: (scriptId: string) => Promise<string>,
  params: ScriptSearchParams,
): Promise<ScriptSearchOutcome> {
  const regex = compileScriptSearchRegex(String(params.query ?? ''), {
    literal: params.literal === true,
    ignoreCase: params.ignoreCase === true,
  });
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const requestedLimit = Number(params.limit);
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.min(MAX_SCRIPT_SEARCH_LIMIT, Math.floor(requestedLimit)))
    : DEFAULT_SCRIPT_SEARCH_LIMIT;
  const requestedMax = Number(params.maxMatches);
  const maxMatches = Number.isFinite(requestedMax)
    ? Math.max(1, Math.min(MAX_SCRIPT_MAX_MATCHES, Math.floor(requestedMax)))
    : DEFAULT_SCRIPT_MAX_MATCHES;

  let candidates: ScriptMeta[];
  if (params.scriptId) {
    const meta = registry.get(String(params.scriptId));
    candidates = meta ? [meta] : [];
  } else {
    candidates = registry
      .values()
      .filter((meta) => matchesScriptUrl(meta.url, params.urlContains, params.urlRegex));
  }

  const collected: ScriptSearchMatch[] = [];
  let totalMatches = 0;
  let truncated = false;
  let scannedScripts = 0;
  const skipped: ScriptSearchSkipped[] = [];
  const requestedTotalBytes = Number(params.maxTotalBytes);
  const maxTotalBytes =
    Number.isFinite(requestedTotalBytes) && requestedTotalBytes > 0
      ? Math.floor(requestedTotalBytes)
      : DEFAULT_SEARCH_TOTAL_BYTES;
  const requestedTime = Number(params.maxTimeMs);
  const maxTimeMs =
    Number.isFinite(requestedTime) && requestedTime > 0
      ? Math.floor(requestedTime)
      : DEFAULT_SEARCH_TIME_MS;
  const requestedScripts = Number(params.maxScripts);
  const maxScripts =
    Number.isFinite(requestedScripts) && requestedScripts > 0
      ? Math.floor(requestedScripts)
      : MAX_SEARCH_SCRIPTS;
  const deadline = Date.now() + maxTimeMs;
  let totalScannedBytes = 0;
  let attemptedScripts = 0;
  let budgetExceeded: ScriptSearchOutcome['budgetExceeded'];

  for (const meta of candidates) {
    if (totalMatches >= maxMatches) {
      truncated = true;
      break;
    }
    if (attemptedScripts >= maxScripts) {
      truncated = true;
      budgetExceeded = 'script_count';
      break;
    }
    if (Date.now() > deadline) {
      truncated = true;
      budgetExceeded = 'time';
      break;
    }
    if (meta.length !== undefined && meta.length > MAX_SEARCH_SCRIPT_BYTES) {
      skipped.push({ scriptId: meta.scriptId, url: meta.url, reason: 'too_large' });
      continue;
    }
    attemptedScripts += 1;
    let source: string;
    try {
      source = await fetchSource(meta.scriptId);
    } catch (error) {
      const tooLarge = /source limit/i.test(error instanceof Error ? error.message : String(error));
      skipped.push({
        scriptId: meta.scriptId,
        url: meta.url,
        reason: tooLarge ? 'too_large' : 'fetch_failed',
      });
      continue;
    }
    const bytes = utf8Bytes(source);
    if (bytes > MAX_SEARCH_SCRIPT_BYTES) {
      skipped.push({ scriptId: meta.scriptId, url: meta.url, reason: 'too_large' });
      continue;
    }
    if (totalScannedBytes + bytes > maxTotalBytes) {
      truncated = true;
      budgetExceeded = 'total_bytes';
      break;
    }
    totalScannedBytes += bytes;
    scannedScripts += 1;
    const result = searchSource(source, regex, meta, {
      maxMatches: maxMatches - totalMatches,
      deadline,
    });
    totalMatches += result.totalFound;
    if (result.truncated) truncated = true;
    if (result.timedOut) {
      budgetExceeded = 'time';
      collected.push(...result.matches);
      break;
    }
    collected.push(...result.matches);
    if (Date.now() > deadline) {
      truncated = true;
      budgetExceeded = 'time';
      break;
    }
  }

  const page = collected.slice(offset, offset + limit);
  return {
    matches: page,
    totalMatches,
    offset,
    limit,
    hasMore: offset + page.length < totalMatches,
    truncated,
    scannedScripts,
    skippedScripts: skipped.length,
    skipped: skipped.slice(0, 20),
    ...(budgetExceeded ? { budgetExceeded } : {}),
  };
}
