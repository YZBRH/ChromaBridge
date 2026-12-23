/**
 * WebSocket payload pattern analysis for chrome_network_capture.
 *
 * Groups retained text frames by JSON shape or normalized text pattern, counts
 * directions/bytes, and aggregates JSON field paths. Bounded and deterministic
 * so it can run at stop time over the bounded frame snapshot.
 */

import type { WebSocketFrameInfo, WebSocketSnapshot } from './network-capture-websocket';
import { truncateUtf8 } from './network-capture-budget';

export type WsPatternKind = 'json' | 'text' | 'binary';

export interface WsPatternGroup {
  pattern: string;
  kind: WsPatternKind;
  count: number;
  sent: number;
  received: number;
  bytes: number;
  sample: string;
  url?: string;
  firstTimestamp?: number;
  lastTimestamp?: number;
}

export interface WsJsonFieldStat {
  path: string;
  count: number;
  types: Record<string, number>;
}

export interface WsAnalysisOptions {
  filter?: string;
  direction?: 'sent' | 'received' | 'all';
  urlContains?: string;
  limit?: number;
  sampleBytes?: number;
  maxJsonFields?: number;
}

export interface WsAnalysisResult {
  websocketCount: number;
  totalFrames: number;
  analyzedFrames: number;
  filteredOut: number;
  parseableJsonFrames: number;
  binaryFrames: number;
  textFrames: number;
  patternCount: number;
  groups: WsPatternGroup[];
  groupsTruncated: boolean;
  jsonFields: WsJsonFieldStat[];
  jsonFieldsTruncated: boolean;
  filter?: string;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const DEFAULT_SAMPLE_BYTES = 256;
const DEFAULT_MAX_JSON_FIELDS = 50;

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

export const MAX_JSON_SHAPE_DEPTH = 2;
export const MAX_JSON_SHAPE_NODES = 64;
const MAX_JSON_SHAPE_KEYS = 20;

/** Deterministic structural shape of a parsed JSON value (depth/node bounded). */
export function describeJsonShape(
  value: unknown,
  depth = 0,
  budget: { remaining: number } = { remaining: MAX_JSON_SHAPE_NODES },
): string {
  if (budget.remaining <= 0) return '…';
  budget.remaining -= 1;
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (depth >= MAX_JSON_SHAPE_DEPTH) return 'array';
    if (value.length === 0) return '[]';
    const shapes = new Set<string>();
    for (const item of value.slice(0, 5)) {
      shapes.add(describeJsonShape(item, depth + 1, budget));
    }
    if (shapes.size === 1) return `[${Array.from(shapes)[0]}]`;
    return `[${Array.from(shapes).sort().join('|')}]`;
  }
  if (typeof value === 'object') {
    if (depth >= MAX_JSON_SHAPE_DEPTH) return 'object';
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const limited = keys.slice(0, MAX_JSON_SHAPE_KEYS);
    const parts = limited.map((key) => `${key}:${describeJsonShape(obj[key], depth + 1, budget)}`);
    if (keys.length > limited.length) parts.push('…');
    return `{${parts.join(',')}}`;
  }
  return typeof value;
}

function parseJsonPayload(payload: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = payload.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

/** Normalize variable tokens (numbers, UUIDs, timestamps, hex) for grouping. */
export function normalizeTextPayload(payload: string): string {
  const trimmed = payload.trim();
  if (!trimmed) return 'text:(empty)';
  const normalized = trimmed
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(
      /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
      '<time>',
    )
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b\d+(?:\.\d+)?\b/g, '<num>');
  if (normalized.length <= 80) return `text:${normalized}`;
  return `text:${normalized.slice(0, 79)}…`;
}

function parseFilter(filter: string | undefined): {
  regex?: RegExp;
  literal?: string;
} {
  if (!filter) return {};
  const trimmed = filter.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('/')) {
    const last = trimmed.lastIndexOf('/');
    if (last > 0) {
      const pattern = trimmed.slice(1, last);
      const flags = trimmed.slice(last + 1);
      try {
        return { regex: new RegExp(pattern, flags) };
      } catch {
        // fall through to literal
      }
    }
  }
  return { literal: trimmed };
}

function frameMatchesFilter(
  payload: string,
  filter: { regex?: RegExp; literal?: string },
): boolean {
  if (filter.regex) {
    filter.regex.lastIndex = 0;
    return filter.regex.test(payload);
  }
  if (filter.literal !== undefined) return payload.includes(filter.literal);
  return true;
}

function collectJsonPaths(
  value: unknown,
  path: string,
  depth: number,
  found: Map<string, string>,
  maxDepth = 2,
): void {
  if (path) found.set(path, jsonTypeOf(value));
  if (depth >= maxDepth) return;
  if (Array.isArray(value)) {
    if (value.length > 0) {
      const nextPath = path ? `${path}[]` : '[]';
      collectJsonPaths(value[0], nextPath, depth + 1, found, maxDepth);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      collectJsonPaths(child, path ? `${path}.${key}` : key, depth + 1, found, maxDepth);
    }
  }
}

/** Analyze a flat frame list (exported for tests) or a snapshot. */
export function analyzeWebSocketFrames(
  frames: WebSocketFrameInfo[],
  options: WsAnalysisOptions = {},
): Omit<WsAnalysisResult, 'websocketCount'> {
  const limit = clampInt(options.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const sampleBytes = clampInt(options.sampleBytes, DEFAULT_SAMPLE_BYTES, 64, 2048);
  const maxJsonFields = clampInt(options.maxJsonFields, DEFAULT_MAX_JSON_FIELDS, 1, 200);
  const filterSpec = parseFilter(options.filter);
  const direction = options.direction ?? 'all';
  const urlContains = typeof options.urlContains === 'string' ? options.urlContains : '';

  const groups = new Map<string, WsPatternGroup>();
  const fieldCounts = new Map<string, WsJsonFieldStat>();

  let analyzedFrames = 0;
  let filteredOut = 0;
  let parseableJsonFrames = 0;
  let binaryFrames = 0;
  let textFrames = 0;

  for (const frame of frames) {
    if (direction !== 'all' && frame.direction !== direction) {
      filteredOut += 1;
      continue;
    }
    if (urlContains && !String(frame.url || '').includes(urlContains)) {
      filteredOut += 1;
      continue;
    }
    const payload = frame.payload;
    // Binary frames are identified by opcode (2) rather than payload type:
    // fullFrames=true keeps binary payloads as base64 strings, which would
    // otherwise be misclassified as text/JSON.
    const isBinary = frame.opcode === 2 || typeof payload !== 'string';
    let payloadText = '';
    let sampleText = '';
    if (isBinary) {
      payloadText = '';
    } else {
      payloadText = payload;
    }
    if (!isBinary && filterSpec.literal === undefined && !filterSpec.regex) {
      // no payload filter
    } else if (!isBinary && !frameMatchesFilter(payloadText, filterSpec)) {
      filteredOut += 1;
      continue;
    } else if (isBinary && (filterSpec.literal !== undefined || filterSpec.regex)) {
      filteredOut += 1;
      continue;
    }

    analyzedFrames += 1;
    let kind: WsPatternKind = 'text';
    let pattern: string;
    if (isBinary) {
      kind = 'binary';
      binaryFrames += 1;
      pattern = 'binary';
      sampleText = JSON.stringify(payload);
      try {
        sampleText = truncateUtf8(sampleText, sampleBytes).text;
      } catch {
        // keep JSON text
      }
    } else {
      textFrames += 1;
      const parsed = parseJsonPayload(payloadText);
      if (parsed.ok) {
        kind = 'json';
        parseableJsonFrames += 1;
        pattern = `json:${describeJsonShape(parsed.value).slice(0, 300)}`;
        sampleText = truncateUtf8(payloadText.trim(), sampleBytes).text;
        const found = new Map<string, string>();
        collectJsonPaths(parsed.value, '', 0, found);
        for (const [path, type] of found) {
          let stat = fieldCounts.get(path);
          if (!stat) {
            stat = { path, count: 0, types: {} };
            fieldCounts.set(path, stat);
          }
          stat.count += 1;
          stat.types[type] = (stat.types[type] || 0) + 1;
        }
      } else {
        pattern = normalizeTextPayload(payloadText);
        sampleText = truncateUtf8(payloadText, sampleBytes).text;
      }
    }

    let group = groups.get(pattern);
    if (!group) {
      group = {
        pattern,
        kind,
        count: 0,
        sent: 0,
        received: 0,
        bytes: 0,
        sample: sampleText,
        ...(frame.url ? { url: frame.url } : {}),
      };
      groups.set(pattern, group);
    }
    group.count += 1;
    if (frame.direction === 'sent') group.sent += 1;
    else group.received += 1;
    group.bytes += Number.isFinite(frame.length)
      ? frame.length
      : typeof payload === 'string'
        ? payload.length
        : 0;
    if (frame.timestamp !== undefined) {
      if (group.firstTimestamp === undefined || frame.timestamp < group.firstTimestamp) {
        group.firstTimestamp = frame.timestamp;
      }
      if (group.lastTimestamp === undefined || frame.timestamp > group.lastTimestamp) {
        group.lastTimestamp = frame.timestamp;
      }
    }
  }

  const allGroups = Array.from(groups.values()).sort(
    (a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern),
  );
  const jsonFields = Array.from(fieldCounts.values()).sort(
    (a, b) => b.count - a.count || a.path.localeCompare(b.path),
  );

  const result: Omit<WsAnalysisResult, 'websocketCount'> = {
    totalFrames: frames.length,
    analyzedFrames,
    filteredOut,
    parseableJsonFrames,
    binaryFrames,
    textFrames,
    patternCount: allGroups.length,
    groups: allGroups.slice(0, limit),
    groupsTruncated: allGroups.length > limit,
    jsonFields: jsonFields.slice(0, maxJsonFields),
    jsonFieldsTruncated: jsonFields.length > maxJsonFields,
  };
  if (options.filter) result.filter = options.filter;
  return result;
}

export function analyzeWebSocketSnapshot(
  snapshot: WebSocketSnapshot,
  options: WsAnalysisOptions = {},
): WsAnalysisResult {
  const frames: WebSocketFrameInfo[] = [];
  for (const socket of snapshot.websockets || []) {
    for (const frame of socket.frames || []) frames.push(frame);
  }
  return {
    websocketCount: snapshot.websocketCount ?? (snapshot.websockets?.length || 0),
    ...analyzeWebSocketFrames(frames, options),
  };
}
