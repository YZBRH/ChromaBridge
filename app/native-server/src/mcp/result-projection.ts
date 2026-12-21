/**
 * Field-path projection for tool results (`select` / `omit`).
 *
 * Path grammar (intentionally small):
 *   - `a.b.c`          property traversal
 *   - `items[].name`   iterate an array, then take `name` from each element
 *   - `a[].b[].c`      nested array traversal
 *
 * Scalar array indexes (`items[0]`) are not supported and are reported as
 * invalid instead of being silently reinterpreted.
 *
 * `select` keeps only the matching paths while preserving the original
 * structure and array lengths (non-matching array elements become `{}`).
 * `omit` deletes the matching paths and keeps every sibling.
 */

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** Hard limits keep a pathological result or path list from stalling a call. */
const MAX_PATHS = 20;
const MAX_PATH_CHARS = 512;
const MAX_PATH_SEGMENTS = 32;
const MAX_NODE_VISITS = 50_000;
const MAX_AVAILABLE_NAMES = 30;
const MAX_AVAILABLE_CHARS = 1024;
const MAX_SIDE_BYTES = 1024;

type Segment = { type: 'prop'; key: string } | { type: 'each' };

interface ParsedPath {
  raw: string;
  segments: Segment[];
}

interface PathCollection {
  paths: string[];
  invalid: string[];
}

export interface ProjectionReport {
  unmatched: string[];
  invalid: string[];
  truncated: boolean;
}

export interface ProjectionResult {
  value: unknown;
  report: ProjectionReport;
  /** False when the payload must be left byte-for-byte untouched. */
  applied: boolean;
}

interface WalkContext {
  visits: number;
  truncated: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse one dot/[] path. Rejects rather than guessing unsupported syntax. */
function parsePath(
  input: string,
): { ok: true; segments: Segment[] } | { ok: false; reason: string } {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: 'empty path' };
  if (raw.length > MAX_PATH_CHARS) return { ok: false, reason: 'path too long' };

  const segments: Segment[] = [];
  let i = 0;
  let expectKey = true;

  while (i < raw.length) {
    const ch = raw[i];

    if (ch === '.') {
      if (expectKey) return { ok: false, reason: 'empty segment' };
      i += 1;
      if (i >= raw.length) return { ok: false, reason: 'trailing dot' };
      expectKey = true;
      continue;
    }

    if (ch === '[') {
      if (expectKey) return { ok: false, reason: 'array marker without a preceding field' };
      if (raw[i + 1] !== ']') {
        return { ok: false, reason: 'only [] array traversal is supported' };
      }
      segments.push({ type: 'each' });
      if (segments.length > MAX_PATH_SEGMENTS) return { ok: false, reason: 'path too deep' };
      i += 2;
      if (i < raw.length) {
        if (raw[i] !== '.') return { ok: false, reason: 'expected . after []' };
        i += 1;
        if (i >= raw.length) return { ok: false, reason: 'trailing dot' };
        expectKey = true;
      }
      continue;
    }

    const start = i;
    while (i < raw.length && raw[i] !== '.' && raw[i] !== '[') i += 1;
    const key = raw.slice(start, i);
    if (!key) return { ok: false, reason: 'empty segment' };
    if (FORBIDDEN_KEYS.has(key)) return { ok: false, reason: `unsafe key "${key}"` };
    segments.push({ type: 'prop', key });
    if (segments.length > MAX_PATH_SEGMENTS) return { ok: false, reason: 'path too deep' };
    expectKey = false;
  }

  if (expectKey) return { ok: false, reason: 'empty segment' };
  return { ok: true, segments };
}

/** Normalize a raw `select`/`omit` argument into string paths + invalid notes. */
function collectPaths(raw: unknown): PathCollection {
  if (raw === undefined || raw === null) return { paths: [], invalid: [] };
  if (!Array.isArray(raw))
    return { paths: [], invalid: ['<value> (expected an array of strings)'] };

  const paths: string[] = [];
  const invalid: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== 'string') {
      invalid.push(`<entry ${i}> (expected a string)`);
      continue;
    }
    if (paths.length >= MAX_PATHS) {
      invalid.push(`<entry ${i}> (path limit ${MAX_PATHS} reached)`);
      continue;
    }
    paths.push(item);
  }
  return { paths, invalid };
}

function parsePaths(
  raw: unknown,
  kind: 'select' | 'omit',
): {
  parsed: ParsedPath[];
  invalid: string[];
  hasAny: boolean;
} {
  const collected = collectPaths(raw);
  const parsed: ParsedPath[] = [];
  const invalid = collected.invalid.slice();
  for (const rawPath of collected.paths) {
    const result = parsePath(rawPath);
    if (!result.ok) {
      invalid.push(`${rawPath} (${result.reason})`);
      continue;
    }
    // `omit: ['items[]']` has no field to delete; reject instead of guessing.
    if (kind === 'omit' && result.segments[result.segments.length - 1]?.type === 'each') {
      invalid.push(`${rawPath} (array marker must be followed by a field)`);
      continue;
    }
    parsed.push({ raw: rawPath, segments: result.segments });
  }
  return { parsed, invalid, hasAny: collected.paths.length > 0 };
}

interface WalkResult {
  ok: boolean;
  value: unknown;
  /** Number of concrete leaf values selected. */
  hits: number;
  /** True when the path legitimately ends at an empty array. */
  emptyLeaf: boolean;
}

function miss(): WalkResult {
  return { ok: false, value: undefined, hits: 0, emptyLeaf: false };
}

function budgetExceeded(ctx: WalkContext): WalkResult {
  ctx.truncated = true;
  return miss();
}

function selectWalk(
  value: unknown,
  segments: Segment[],
  index: number,
  ctx: WalkContext,
): WalkResult {
  if (ctx.truncated) return miss();
  ctx.visits += 1;
  if (ctx.visits > MAX_NODE_VISITS) return budgetExceeded(ctx);

  if (index >= segments.length) {
    return { ok: true, value, hits: 1, emptyLeaf: false };
  }

  const segment = segments[index];

  if (segment.type === 'prop') {
    if (!isPlainObject(value) || !Object.prototype.hasOwnProperty.call(value, segment.key)) {
      return miss();
    }
    const child = selectWalk(value[segment.key], segments, index + 1, ctx);
    if (!child.ok || (child.hits === 0 && !child.emptyLeaf)) return miss();
    const out: Record<string, unknown> = {};
    Object.defineProperty(out, segment.key, {
      value: child.value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
    return { ok: true, value: out, hits: child.hits, emptyLeaf: child.emptyLeaf };
  }

  if (!Array.isArray(value)) return miss();

  let hits = 0;
  let emptyLeaf = false;
  if (index === segments.length - 1) {
    emptyLeaf = value.length === 0;
    hits = value.length;
    return { ok: true, value: value.slice(), hits, emptyLeaf };
  }

  // An empty intermediate array is a valid structural result: keep it so the
  // selected payload mirrors the original shape (`a[].b[].c` -> `{b: []}`).
  if (value.length === 0) {
    return { ok: true, value: [], hits: 0, emptyLeaf: true };
  }

  const out: unknown[] = value.map((element) => {
    const child = selectWalk(element, segments, index + 1, ctx);
    if (child.emptyLeaf) emptyLeaf = true;
    if (!child.ok || (child.hits === 0 && !child.emptyLeaf)) return {};
    hits += child.hits;
    return child.value;
  });
  return { ok: true, value: out, hits, emptyLeaf };
}

/** Deep-merge two selected projections; arrays merge by index to keep length. */
function mergeProjected(a: unknown, b: unknown): unknown {
  if (a === undefined) return b;
  if (b === undefined) return a;

  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.max(a.length, b.length);
    const out: unknown[] = new Array(length);
    for (let i = 0; i < length; i += 1) {
      out[i] = mergeProjected(a[i], b[i]);
    }
    return out;
  }

  if (isPlainObject(a) && isPlainObject(b)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(a)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      Object.defineProperty(out, key, {
        value: a[key],
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    for (const key of Object.keys(b)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      Object.defineProperty(out, key, {
        value: mergeProjected(out[key], b[key]),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return out;
  }

  return b;
}

function omitWalk(value: unknown, segments: Segment[], index: number, ctx: WalkContext): void {
  if (ctx.truncated) return;
  ctx.visits += 1;
  if (ctx.visits > MAX_NODE_VISITS) {
    ctx.truncated = true;
    return;
  }

  const segment = segments[index];
  if (!segment) return;

  if (segment.type === 'prop') {
    if (!isPlainObject(value) || !Object.prototype.hasOwnProperty.call(value, segment.key)) return;
    if (index === segments.length - 1) {
      delete value[segment.key];
      return;
    }
    omitWalk(value[segment.key], segments, index + 1, ctx);
    return;
  }

  if (!Array.isArray(value)) return;
  for (const element of value) {
    if (ctx.truncated) return;
    omitWalk(element, segments, index + 1, ctx);
  }
}

function availableNames(root: unknown): string {
  if (Array.isArray(root)) return `[array with ${root.length} item(s)]`;
  if (!isPlainObject(root)) return '';
  const keys = Object.keys(root).filter((key) => !FORBIDDEN_KEYS.has(key));
  if (keys.length === 0) return '(none)';
  const capped = keys.slice(0, MAX_AVAILABLE_NAMES);
  let text = capped.join(', ');
  if (keys.length > capped.length) text += `, … (+${keys.length - capped.length} more)`;
  return truncateUtf8(text, MAX_AVAILABLE_CHARS);
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let end = text.length;
  while (end > 0 && Buffer.byteLength(text.slice(0, end), 'utf8') > maxBytes) end -= 1;
  return text.slice(0, end);
}

function buildSideText(report: ProjectionReport, root: unknown): string | null {
  const parts: string[] = [];
  if (report.invalid.length > 0) parts.push(`invalid: ${report.invalid.join('; ')}`);
  if (report.unmatched.length > 0) parts.push(`unmatched: ${report.unmatched.join(', ')}`);
  if (report.invalid.length > 0 || report.unmatched.length > 0) {
    const names = availableNames(root);
    if (names) parts.push(`available: ${names}`);
  }
  if (report.truncated) parts.push('truncated: traversal limit reached');
  if (parts.length === 0) return null;
  return truncateUtf8(`[projection] ${parts.join('; ')}`, MAX_SIDE_BYTES);
}

/**
 * Apply `select`/`omit` to a parsed JSON payload. Mutates `root` when omitting;
 * callers pass freshly parsed values.
 */
export function projectJsonValue(
  root: unknown,
  options: { select?: unknown; omit?: unknown },
): ProjectionResult {
  const select = parsePaths(options.select, 'select');
  const omit = parsePaths(options.omit, 'omit');

  const report: ProjectionReport = {
    unmatched: [],
    invalid: [...select.invalid, ...omit.invalid],
    truncated: false,
  };

  // An invalid-only select behaves like an absent one: the payload is left
  // intact rather than replaced by `{}` because of a typo.
  const selectActive = select.hasAny && select.parsed.length > 0;
  const omitActive = omit.hasAny && omit.parsed.length > 0;
  if (!selectActive && !omitActive) {
    return { value: root, report, applied: false };
  }

  const ctx: WalkContext = { visits: 0, truncated: false };
  let value = root;

  if (omitActive) {
    for (const path of omit.parsed) omitWalk(value, path.segments, 0, ctx);
  }

  if (selectActive) {
    let merged: unknown = undefined;
    for (const path of select.parsed) {
      const walk = selectWalk(value, path.segments, 0, ctx);
      if (walk.ok && (walk.hits > 0 || walk.emptyLeaf)) {
        merged = mergeProjected(merged, walk.value);
      } else {
        report.unmatched.push(path.raw);
      }
    }
    value = merged === undefined ? {} : merged;
  }

  report.truncated = ctx.truncated;
  return { value, report, applied: true };
}

/** Build the `[projection] …` side block, or null when nothing needs saying. */
export function projectionSideText(report: ProjectionReport, root: unknown): string | null {
  return buildSideText(report, root);
}
