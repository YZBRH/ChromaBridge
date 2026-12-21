/**
 * Pure HAR 1.2 conversion helpers.
 *
 * Two directions are supported:
 * - captured network requests (webRequest / Debugger shape) -> HAR 1.2
 * - HAR 1.2 -> workbench history entries (or generic capture-like requests)
 *
 * This module deliberately has no chrome.* dependency so the side panel can
 * import it directly. Every helper is synchronous and side-effect free.
 */

import { base64ToBytes, bytesToBase64 } from './http';

export const HAR_VERSION = '1.2' as const;
export const DEFAULT_MAX_HAR_ENTRIES = 500;
/** Hard cap for an imported HAR document (5 MB). */
export const MAX_HAR_BYTES = 5 * 1024 * 1024;
/** Inline export limit; larger HARs are staged through the bridge uploads dir. */
export const INLINE_HAR_BYTES = 256 * 1024;
export const WORKBENCH_HISTORY_KEY = 'cmp.workbench.history.v1';
export const WORKBENCH_HISTORY_LIMIT = 20;
export const WORKBENCH_BODY_LIMIT = 128 * 1024;

export interface HarHeader {
  name: string;
  value: string;
}

export interface HarCookie {
  name: string;
  value: string;
  path?: string;
  domain?: string;
  expires?: string;
  httpOnly?: boolean;
  secure?: boolean;
  comment?: string;
}

export interface HarQueryString {
  name: string;
  value: string;
}

export interface HarPostDataParam {
  name: string;
  value?: string;
  fileName?: string;
  contentType?: string;
  comment?: string;
}

export interface HarPostData {
  mimeType: string;
  params?: HarPostDataParam[];
  text?: string;
  comment?: string;
}

export interface HarRequest {
  method: string;
  url: string;
  httpVersion: string;
  cookies: HarCookie[];
  headers: HarHeader[];
  queryString: HarQueryString[];
  postData?: HarPostData;
  headersSize: number;
  bodySize: number;
  comment?: string;
}

export interface HarContent {
  size: number;
  compression?: number;
  mimeType: string;
  text?: string;
  encoding?: 'base64';
  comment?: string;
}

export interface HarResponse {
  status: number;
  statusText: string;
  httpVersion: string;
  cookies: HarCookie[];
  headers: HarHeader[];
  content: HarContent;
  redirectURL: string;
  headersSize: number;
  bodySize: number;
  comment?: string;
}

export interface HarTimings {
  blocked: number;
  dns: number;
  connect: number;
  send: number;
  wait: number;
  receive: number;
  ssl: number;
  comment?: string;
}

export interface HarEntry {
  startedDateTime: string;
  time: number;
  request: HarRequest;
  response: HarResponse;
  cache: Record<string, unknown>;
  timings: HarTimings;
  serverIPAddress?: string;
  connection?: string;
  pageref?: string;
  comment?: string;
  /** Custom fields (HAR allows `_`-prefixed extensions). */
  _resourceType?: string;
  _error?: string;
  _defaulted?: string[];
}

export interface HarPage {
  startedDateTime: string;
  id: string;
  title: string;
  pageTimings: { onContentLoad?: number; onLoad?: number };
}

export interface HarLog {
  version: typeof HAR_VERSION;
  creator: { name: string; version: string; comment?: string };
  browser?: { name: string; version: string; comment?: string };
  pages?: HarPage[];
  entries: HarEntry[];
  comment?: string;
}

export interface HarFile {
  log: HarLog;
}

/**
 * Common shape produced by both capture backends after stop processing.
 * `status` is a number for webRequest and a string ('complete'/'error') for
 * Debugger; `statusCode` carries the HTTP status in the latter case.
 */
export interface HarSourceRequest {
  requestId?: string;
  url: string;
  method?: string;
  type?: string;
  requestTime?: number;
  responseTime?: number;
  requestHeaders?: Record<string, string>;
  specificRequestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  specificResponseHeaders?: Record<string, string>;
  requestBody?: unknown;
  responseBody?: unknown;
  base64Encoded?: boolean;
  status?: number | string;
  statusCode?: number;
  statusText?: string;
  responseSize?: number;
  encodedDataLength?: number;
  mimeType?: string;
  errorText?: string;
  protocol?: string;
  timing?: Record<string, number | undefined>;
  remoteIPAddress?: string;
  remotePort?: number;
  [key: string]: unknown;
}

export interface HarBuildOptions {
  creatorName?: string;
  creatorVersion?: string;
  browserName?: string;
  browserVersion?: string;
  captureStartTime?: number;
  captureEndTime?: number;
  tabUrl?: string;
  tabTitle?: string;
  commonRequestHeaders?: Record<string, string>;
  commonResponseHeaders?: Record<string, string>;
  maxEntries?: number;
  /** Hard cap for the serialized document; oversized bodies are dropped. */
  maxBytes?: number;
  comment?: string;
}

export interface HarBuildResult {
  har: HarFile;
  entries: number;
  bytes: number;
  warnings: string[];
}

export interface HarParseOptions {
  maxEntries?: number;
}

export interface ParsedHarEntry {
  startedDateTime: string;
  time: number;
  method: string;
  url: string;
  status: number;
  statusText: string;
  httpVersion: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  requestBody: string;
  responseBody: string;
  responseBodyBase64: boolean;
  mimeType: string;
  size: number;
  redirectedTo: string;
  error?: string;
  warnings: string[];
}

export interface HarParseResult {
  entries: ParsedHarEntry[];
  totalEntries: number;
  truncated: boolean;
  warnings: string[];
}

/** Workbench history storage shape (kept structurally compatible with the panel). */
export interface WorkbenchHistoryEntryLike {
  id: string;
  time: number;
  method: string;
  url: string;
  status: number;
  elapsedMs: number;
  headers: Array<{ key: string; value: string }>;
  body: string;
  bodyTruncated?: boolean;
  followRedirects: boolean;
  timeout: number;
  response?: {
    status: number;
    statusText: string;
    headers: Record<string, string>;
    contentType: string;
    body: string;
    binary: boolean;
    size: number;
    elapsedMs: number;
    finalUrl: string;
    truncated: boolean;
    warnings: string[];
    bodyTruncated?: boolean;
  };
}

export class HarValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HarValidationError';
  }
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

function base64Bytes(value: string): number {
  if (!value) return 0;
  const clean = value.replace(/[\r\n\t ]+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function headerRecordToPairs(...records: Array<Record<string, string> | undefined>): HarHeader[] {
  const out: HarHeader[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    for (const [rawName, rawValue] of Object.entries(record)) {
      const name = String(rawName || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, value: String(rawValue ?? '') });
    }
  }
  return out;
}

function pairsToRecord(pairs: HarHeader[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) out[pair.name] = pair.value;
  return out;
}

function findHeader(pairs: HarHeader[], name: string): string {
  const target = name.toLowerCase();
  const found = pairs.find((pair) => pair.name.toLowerCase() === target);
  return found?.value ?? '';
}

function parseCookieHeader(value: string): HarCookie[] {
  if (!value) return [];
  return value
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const index = part.indexOf('=');
      if (index < 0) return { name: part, value: '' };
      return { name: part.slice(0, index).trim(), value: part.slice(index + 1) };
    })
    .filter((cookie) => cookie.name);
}

function parseSetCookieHeaders(values: string[]): HarCookie[] {
  const out: HarCookie[] = [];
  for (const raw of values) {
    if (!raw) continue;
    // The first segment before ';' is name=value; attributes follow.
    const first = raw.split(';')[0]?.trim() || '';
    if (!first) continue;
    const index = first.indexOf('=');
    if (index <= 0) continue;
    const cookie: HarCookie = { name: first.slice(0, index).trim(), value: first.slice(index + 1) };
    const attrs = raw.split(';').slice(1);
    for (const attr of attrs) {
      const [rawKey, ...rest] = attr.split('=');
      const key = rawKey.trim().toLowerCase();
      const value = rest.join('=').trim();
      if (key === 'path' && value) cookie.path = value;
      else if (key === 'domain' && value) cookie.domain = value;
      else if (key === 'httponly') cookie.httpOnly = true;
      else if (key === 'secure') cookie.secure = true;
      else if (key === 'expires' && value) {
        const time = Date.parse(value);
        if (Number.isFinite(time)) cookie.expires = new Date(time).toISOString();
      }
    }
    if (cookie.name) out.push(cookie);
  }
  return out;
}

function queryStringFromUrl(url: string): HarQueryString[] {
  try {
    const parsed = new URL(url);
    const out: HarQueryString[] = [];
    parsed.searchParams.forEach((value, name) => {
      out.push({ name, value });
    });
    return out;
  } catch {
    return [];
  }
}

function statusTextFor(status: number): string {
  const known: Record<number, string> = {
    200: 'OK',
    201: 'Created',
    202: 'Accepted',
    204: 'No Content',
    301: 'Moved Permanently',
    302: 'Found',
    304: 'Not Modified',
    307: 'Temporary Redirect',
    308: 'Permanent Redirect',
    400: 'Bad Request',
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    405: 'Method Not Allowed',
    409: 'Conflict',
    410: 'Gone',
    422: 'Unprocessable Entity',
    429: 'Too Many Requests',
    500: 'Internal Server Error',
    502: 'Bad Gateway',
    503: 'Service Unavailable',
    504: 'Gateway Timeout',
  };
  return known[status] || '';
}

function normalizeHttpVersion(protocol: unknown): string {
  const raw = typeof protocol === 'string' ? protocol.trim() : '';
  if (!raw) return 'HTTP/1.1';
  const lower = raw.toLowerCase();
  if (lower === 'h2' || lower === 'http/2' || lower === 'http/2.0') return 'HTTP/2.0';
  if (lower === 'h3' || lower === 'http/3' || lower === 'http/3.0') return 'HTTP/3.0';
  if (lower === 'http/1.0') return 'HTTP/1.0';
  if (lower === 'http/1.1') return 'HTTP/1.1';
  return raw;
}

function isBinaryMarker(value: unknown): value is { binary: true; byteLength: number } {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as any).binary === true &&
    typeof (value as any).byteLength === 'number'
  );
}

function contentFromBody(body: unknown, base64Encoded: boolean, mimeType: string): HarContent {
  const mime = mimeType || 'application/octet-stream';
  if (body === undefined || body === null || body === '') {
    return { size: 0, mimeType: mime };
  }
  if (isBinaryMarker(body)) {
    return {
      size: body.byteLength,
      mimeType: mime,
      comment: 'Binary body omitted; original size retained.',
    };
  }
  const text = typeof body === 'string' ? body : safeStringify(body);
  if (base64Encoded) {
    return { size: base64Bytes(text), mimeType: mime, text, encoding: 'base64' };
  }
  return { size: utf8Bytes(text), mimeType: mime, text };
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

const HAR_TIMING_FIELDS = ['blocked', 'dns', 'connect', 'send', 'wait', 'receive', 'ssl'] as const;

/**
 * HAR 1.2 defines `time` as the sum of the timings that are known (values of
 * -1 are "not applicable" and excluded). Keep this in one place so export and
 * any future import normalization agree.
 */
function harTimingsTotal(timings: HarTimings): number {
  let total = 0;
  for (const field of HAR_TIMING_FIELDS) {
    const value = timings[field];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) total += value;
  }
  return total;
}

function timingFromCdp(
  timing: Record<string, number | undefined> | undefined,
  duration: number,
  defaults: string[],
): HarTimings {
  const timings: HarTimings = {
    blocked: 0,
    dns: 0,
    connect: 0,
    send: 0,
    wait: 0,
    receive: 0,
    ssl: 0,
  };
  const note = (field: string, reason = 'missing from capture timing') => {
    const message = `timings.${field} defaulted to 0 (${reason})`;
    if (!defaults.includes(message)) defaults.push(message);
  };
  if (!timing || typeof timing !== 'object') {
    timings.wait = Math.max(0, duration);
    defaults.push('timings defaulted from duration (no CDP timing data)');
    return timings;
  }
  const positive = (value: number | undefined): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : -1;
  const dnsStart = positive(timing.dnsStart);
  const dnsEnd = positive(timing.dnsEnd);
  const connectStart = positive(timing.connectStart);
  const connectEnd = positive(timing.connectEnd);
  const sslStart = positive(timing.sslStart);
  const sslEnd = positive(timing.sslEnd);
  const sendStart = positive(timing.sendStart);
  const sendEnd = positive(timing.sendEnd);
  const headersStart = positive(timing.receiveHeadersStart);
  const headersEnd = positive(timing.receiveHeadersEnd);

  // CDP has no "blocked" phase; honour it when a caller supplies one and
  // otherwise use the spec-valid default of 0.
  const blocked = positive(timing.blocked);
  if (blocked >= 0) timings.blocked = blocked;
  else note('blocked', 'not reported by CDP');
  if (dnsStart >= 0 && dnsEnd >= dnsStart) timings.dns = dnsEnd - dnsStart;
  else note('dns');
  if (sslStart >= 0 && sslEnd >= sslStart) timings.ssl = sslEnd - sslStart;
  else note('ssl');
  if (connectStart >= 0 && connectEnd >= connectStart) {
    // HAR lists `ssl` separately but also expects `time` to be the sum of
    // every timing field, so keep connect free of the TLS sub-phase.
    timings.connect = Math.max(0, connectEnd - connectStart - timings.ssl);
  } else {
    note('connect');
  }
  if (sendStart >= 0 && sendEnd >= sendStart) timings.send = sendEnd - sendStart;
  else note('send');
  if (sendEnd >= 0 && headersStart >= sendEnd) timings.wait = headersStart - sendEnd;
  else if (sendEnd >= 0 && headersEnd >= sendEnd) timings.wait = headersEnd - sendEnd;
  else note('wait');
  if (headersStart >= 0 && headersEnd >= headersStart) {
    timings.receive = headersEnd - headersStart;
  } else {
    note('receive');
  }
  if (timings.send === 0 && timings.wait === 0 && timings.receive === 0) {
    timings.wait = Math.max(0, duration);
  }
  return timings;
}

function normalizeStatus(source: HarSourceRequest): number {
  if (typeof source.statusCode === 'number' && Number.isFinite(source.statusCode)) {
    return source.statusCode;
  }
  if (typeof source.status === 'number' && Number.isFinite(source.status)) {
    return source.status;
  }
  return 0;
}

function requestBodyForHar(
  source: HarSourceRequest,
  requestHeaders: HarHeader[],
): { postData?: HarPostData; bodySize: number } {
  const body = source.requestBody;
  if (body === undefined || body === null || body === '') return { bodySize: 0 };
  const mimeType = findHeader(requestHeaders, 'content-type') || 'application/octet-stream';
  if (isBinaryMarker(body)) {
    return { bodySize: body.byteLength };
  }
  const text = typeof body === 'string' ? body : safeStringify(body);
  return {
    bodySize: utf8Bytes(text),
    postData: {
      mimeType,
      text,
    },
  };
}

function buildEntry(source: HarSourceRequest, options: HarBuildOptions): HarEntry {
  const defaults: string[] = [];
  const requestHeadersFull = headerRecordToPairs(
    options.commonRequestHeaders,
    source.requestHeaders,
    source.specificRequestHeaders,
  );
  const responseHeadersFull = headerRecordToPairs(
    options.commonResponseHeaders,
    source.responseHeaders,
    source.specificResponseHeaders,
  );
  const requestHeaders = requestHeadersFull;
  const responseHeaders = responseHeadersFull;

  const requestTime =
    typeof source.requestTime === 'number' && Number.isFinite(source.requestTime)
      ? source.requestTime
      : options.captureStartTime || Date.now();
  const responseTime =
    typeof source.responseTime === 'number' && Number.isFinite(source.responseTime)
      ? source.responseTime
      : null;
  const startedDateTime = new Date(requestTime).toISOString();
  const duration =
    responseTime !== null && responseTime >= requestTime ? responseTime - requestTime : 0;
  if (responseTime === null) defaults.push('response time missing; duration reported as 0');
  if (!source.protocol) defaults.push('response protocol missing; HTTP/1.1 assumed');

  const queryString = queryStringFromUrl(source.url);
  const requestCookies = parseCookieHeader(findHeader(requestHeadersFull, 'cookie'));
  const setCookies = responseHeadersFull
    .filter((header) => header.name.toLowerCase() === 'set-cookie')
    .flatMap((header) => parseSetCookieHeaders([header.value]));
  const responseCookies = setCookies;

  const { postData, bodySize: requestBodySize } = requestBodyForHar(source, requestHeadersFull);
  const mimeType =
    source.mimeType ||
    findHeader(responseHeadersFull, 'content-type') ||
    'application/octet-stream';
  const content = contentFromBody(source.responseBody, source.base64Encoded === true, mimeType);
  const status = normalizeStatus(source);
  const timings = timingFromCdp(source.timing, duration, defaults);
  // Keep HAR 1.2 fidelity: time is exactly the sum of the known timings.
  const time = harTimingsTotal(timings);

  const entry: HarEntry = {
    startedDateTime,
    time,
    request: {
      method: String(source.method || 'GET').toUpperCase(),
      url: source.url,
      httpVersion: 'HTTP/1.1',
      cookies: requestCookies,
      headers: requestHeaders,
      queryString,
      headersSize: -1,
      bodySize: requestBodySize,
      ...(postData ? { postData } : {}),
    },
    response: {
      status,
      statusText: source.statusText || statusTextFor(status),
      httpVersion: normalizeHttpVersion(source.protocol),
      cookies: responseCookies,
      headers: responseHeaders,
      content,
      redirectURL: findHeader(responseHeadersFull, 'location'),
      headersSize: -1,
      bodySize:
        typeof source.encodedDataLength === 'number' && source.encodedDataLength >= 0
          ? source.encodedDataLength
          : content.size,
    },
    cache: {},
    timings,
    _resourceType: source.type,
  };
  if (source.remoteIPAddress) entry.serverIPAddress = source.remoteIPAddress;
  if (source.errorText) entry._error = source.errorText;
  if (defaults.length) entry._defaulted = defaults;
  return entry;
}

function trimBodiesForBudget(
  har: HarFile,
  maxBytes: number,
): { trimmed: boolean; warnings: string[] } {
  const warnings: string[] = [];
  if (utf8Bytes(JSON.stringify(har)) <= maxBytes) return { trimmed: false, warnings };
  let trimmed = false;
  for (const entry of har.log.entries) {
    if (entry.response.content.text !== undefined) {
      entry.response.content.comment = 'Body omitted to keep the HAR under the size cap.';
      delete entry.response.content.text;
      delete entry.response.content.encoding;
      trimmed = true;
    }
    if (entry.request.postData?.text !== undefined) {
      entry.request.postData.comment = 'Body omitted to keep the HAR under the size cap.';
      delete entry.request.postData.text;
      trimmed = true;
    }
    if (utf8Bytes(JSON.stringify(har)) <= maxBytes) break;
  }
  if (trimmed) warnings.push(`HAR exceeded ${maxBytes} bytes; message bodies were omitted`);
  return { trimmed, warnings };
}

/**
 * Convert captured requests to a HAR 1.2 document.
 *
 * Timings/protocol come from the Debugger backend when present. The webRequest
 * backend has neither, so safe defaults are used and recorded in `_defaulted`.
 */
export function networkRequestsToHar(
  requests: HarSourceRequest[],
  options: HarBuildOptions = {},
): HarBuildResult {
  const warnings: string[] = [];
  const maxEntries = Math.max(
    1,
    Math.min(options.maxEntries ?? DEFAULT_MAX_HAR_ENTRIES, DEFAULT_MAX_HAR_ENTRIES),
  );
  const input = Array.isArray(requests) ? requests : [];
  const limited = input.slice(0, maxEntries);
  if (input.length > limited.length) {
    warnings.push(`capture truncated to ${maxEntries} HAR entries`);
  }

  const entries = limited
    .filter((request) => request && typeof request.url === 'string' && request.url)
    .map((request) => buildEntry(request, options));

  const start = options.captureStartTime || Date.now();
  const end = options.captureEndTime || start;
  const har: HarFile = {
    log: {
      version: HAR_VERSION,
      creator: {
        name: options.creatorName || 'ChromaBridge',
        version: options.creatorVersion || '1.0.0',
      },
      ...(options.browserName
        ? {
            browser: {
              name: options.browserName,
              version: options.browserVersion || 'unknown',
            },
          }
        : {}),
      ...(options.tabUrl
        ? {
            pages: [
              {
                startedDateTime: new Date(start).toISOString(),
                id: 'page_1',
                title: options.tabTitle || options.tabUrl,
                pageTimings: { onContentLoad: -1, onLoad: Math.max(0, end - start) },
              },
            ],
          }
        : {}),
      entries,
      comment: [options.comment, warnings.length ? warnings.join('; ') : undefined]
        .filter(Boolean)
        .join(' '),
    },
  };
  if (options.tabUrl) for (const entry of entries) entry.pageref = 'page_1';

  const budget = trimBodiesForBudget(har, options.maxBytes ?? MAX_HAR_BYTES);
  warnings.push(...budget.warnings);
  return {
    har,
    entries: entries.length,
    bytes: utf8Bytes(JSON.stringify(har)),
    warnings,
  };
}

/** Build a HAR document from workbench history entries (side panel export). */
export function historyEntriesToHar(
  history: WorkbenchHistoryEntryLike[],
  options: HarBuildOptions = {},
): HarBuildResult {
  const warnings: string[] = [];
  const maxEntries = Math.max(
    1,
    Math.min(options.maxEntries ?? WORKBENCH_HISTORY_LIMIT, DEFAULT_MAX_HAR_ENTRIES),
  );
  const entries: HarEntry[] = [];
  for (const raw of (Array.isArray(history) ? history : []).slice(0, maxEntries)) {
    if (!raw || typeof raw.url !== 'string' || !raw.url) continue;
    const headers: Record<string, string> = {};
    for (const row of Array.isArray(raw.headers) ? raw.headers : []) {
      if (!row || typeof row.key !== 'string' || !row.key.trim()) continue;
      headers[row.key] = String(row.value ?? '');
    }
    const responseHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw.response?.headers || {})) {
      responseHeaders[name] = String(value ?? '');
    }
    const entry = buildEntry(
      {
        url: raw.url,
        method: raw.method || 'GET',
        requestTime: raw.time || Date.now(),
        responseTime: (raw.time || Date.now()) + Math.max(0, raw.elapsedMs || 0),
        requestHeaders: headers,
        responseHeaders,
        requestBody: raw.body || undefined,
        responseBody: raw.response?.body || undefined,
        status: raw.response?.status ?? raw.status ?? 0,
        statusText: raw.response?.statusText,
        mimeType: raw.response?.contentType,
        responseSize: raw.response?.size,
        timing: undefined,
      },
      options,
    );
    entries.push(entry);
  }
  const har: HarFile = {
    log: {
      version: HAR_VERSION,
      creator: {
        name: options.creatorName || 'ChromaBridge workbench',
        version: options.creatorVersion || '1.0.0',
      },
      entries,
    },
  };
  const budget = trimBodiesForBudget(har, options.maxBytes ?? MAX_HAR_BYTES);
  warnings.push(...budget.warnings);
  return {
    har,
    entries: entries.length,
    bytes: utf8Bytes(JSON.stringify(har)),
    warnings,
  };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function headerPairsFromHar(value: unknown): HarHeader[] {
  if (!Array.isArray(value)) return [];
  const out: HarHeader[] = [];
  for (const item of value) {
    const pair = asObject(item);
    if (!pair) continue;
    const name = typeof pair.name === 'string' ? pair.name : '';
    if (!name) continue;
    out.push({ name, value: String(pair.value ?? '') });
  }
  return out;
}

function bodyFromHarPostData(postData: unknown): string {
  const data = asObject(postData);
  if (!data) return '';
  if (typeof data.text === 'string') {
    return data.text;
  }
  if (Array.isArray(data.params)) {
    const parts: string[] = [];
    for (const item of data.params) {
      const param = asObject(item);
      if (!param || typeof param.name !== 'string') continue;
      const value = String(param.value ?? '');
      parts.push(`${encodeURIComponent(param.name)}=${encodeURIComponent(value)}`);
    }
    return parts.join('&');
  }
  return '';
}

function bodyFromHarContent(content: unknown): {
  body: string;
  base64: boolean;
  size: number;
  warnings: string[];
} {
  const data = asObject(content);
  if (!data) return { body: '', base64: false, size: 0, warnings: [] };
  const size = typeof data.size === 'number' && Number.isFinite(data.size) ? data.size : 0;
  if (typeof data.text !== 'string') return { body: '', base64: false, size, warnings: [] };
  const encoding = typeof data.encoding === 'string' ? data.encoding.toLowerCase() : '';
  if (encoding === 'base64') {
    return { body: data.text, base64: true, size: size || base64Bytes(data.text), warnings: [] };
  }
  return { body: data.text, base64: false, size: size || utf8Bytes(data.text), warnings: [] };
}

/**
 * Validate and parse a HAR 1.x document into flat entries. Malformed entries
 * are skipped with a warning; a document with no usable entries throws.
 */
export function parseHar(input: string | unknown, options: HarParseOptions = {}): HarParseResult {
  const maxEntries = Math.max(
    1,
    Math.min(options.maxEntries ?? DEFAULT_MAX_HAR_ENTRIES, DEFAULT_MAX_HAR_ENTRIES),
  );
  const warnings: string[] = [];
  let document: unknown = input;
  if (typeof input === 'string') {
    if (utf8Bytes(input) > MAX_HAR_BYTES) {
      throw new HarValidationError(`HAR exceeds the ${MAX_HAR_BYTES} byte limit`);
    }
    try {
      document = JSON.parse(input);
    } catch (error) {
      throw new HarValidationError(
        `HAR is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const root = asObject(document);
  if (!root) throw new HarValidationError('HAR root must be a JSON object');
  const log = asObject(root.log);
  if (!log) throw new HarValidationError('HAR must contain a log object');
  if (typeof log.version !== 'string' || !/^1\.\d+$/.test(log.version.trim())) {
    throw new HarValidationError('HAR log.version must be 1.1 or 1.2');
  }
  if (!Array.isArray(log.entries)) {
    throw new HarValidationError('HAR log.entries must be an array');
  }
  const allEntries = log.entries;
  const limited = allEntries.slice(0, maxEntries);
  if (allEntries.length > limited.length) {
    warnings.push(
      `HAR contains ${allEntries.length} entries; only the first ${maxEntries} were imported`,
    );
  }

  const entries: ParsedHarEntry[] = [];
  limited.forEach((raw, index) => {
    const entry = asObject(raw);
    const request = asObject(entry?.request);
    const response = asObject(entry?.response);
    const url = typeof request?.url === 'string' ? request.url.trim() : '';
    if (!entry || !request || !response || !url) {
      warnings.push(`skipped entry ${index}: missing request.url/response`);
      return;
    }
    const method =
      typeof request.method === 'string' && request.method ? request.method.toUpperCase() : 'GET';
    const requestHeaders = headerPairsFromHar(request.headers);
    const responseHeaders = headerPairsFromHar(response.headers);
    const content = asObject(response.content);
    const parsedBody = bodyFromHarContent(content);
    if (parsedBody.warnings.length > 0) {
      warnings.push(...parsedBody.warnings.map((warning) => `entry ${index}: ${warning}`));
    }
    const status =
      typeof response.status === 'number' && Number.isFinite(response.status) ? response.status : 0;
    const time = typeof entry.time === 'number' && Number.isFinite(entry.time) ? entry.time : 0;
    entries.push({
      startedDateTime:
        typeof entry.startedDateTime === 'string' && entry.startedDateTime
          ? entry.startedDateTime
          : new Date().toISOString(),
      time,
      method,
      url,
      status,
      statusText:
        typeof response.statusText === 'string' ? response.statusText : statusTextFor(status),
      httpVersion:
        typeof response.httpVersion === 'string' && response.httpVersion
          ? response.httpVersion
          : 'HTTP/1.1',
      requestHeaders: pairsToRecord(requestHeaders),
      responseHeaders: pairsToRecord(responseHeaders),
      requestBody: bodyFromHarPostData(request.postData),
      responseBody: parsedBody.body,
      responseBodyBase64: parsedBody.base64,
      mimeType:
        typeof content?.mimeType === 'string'
          ? content.mimeType
          : findHeader(responseHeaders, 'content-type'),
      size: parsedBody.size,
      redirectedTo: typeof response.redirectURL === 'string' ? response.redirectURL : '',
      error: typeof entry._error === 'string' ? entry._error : undefined,
      warnings: parsedBody.warnings,
    });
  });

  if (entries.length === 0) {
    throw new HarValidationError('HAR contains no usable entries');
  }
  return {
    entries,
    totalEntries: allEntries.length,
    truncated: allEntries.length > limited.length,
    warnings,
  };
}

function capText(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}

/**
 * Convert parsed HAR entries into the workbench history storage shape.
 * Bodies are capped at 128 KB per side to respect chrome.storage.local.
 */
export function harToWorkbenchHistory(
  parsed: HarParseResult | ParsedHarEntry[],
  limit = WORKBENCH_HISTORY_LIMIT,
): WorkbenchHistoryEntryLike[] {
  const entries = Array.isArray(parsed) ? parsed : parsed.entries;
  const max = Math.max(0, Math.min(limit, WORKBENCH_HISTORY_LIMIT));
  return entries.slice(0, max).map((entry, index) => {
    const time = Date.parse(entry.startedDateTime);
    const started = Number.isFinite(time) ? time : Date.now() - index;
    const requestBody = capText(entry.requestBody || '', WORKBENCH_BODY_LIMIT);
    const responseBody = capText(entry.responseBody || '', WORKBENCH_BODY_LIMIT);
    const headers = Object.entries(entry.requestHeaders)
      .slice(0, 100)
      .map(([key, value]) => ({ key, value }));
    const responseHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(entry.responseHeaders)) {
      responseHeaders[key] = value;
    }
    return {
      id: `har-${started}-${index}`,
      time: started,
      method: entry.method,
      url: entry.url,
      status: entry.status,
      elapsedMs: Math.max(0, entry.time),
      headers,
      body: requestBody.text,
      bodyTruncated: requestBody.truncated,
      followRedirects: true,
      timeout: 15,
      response: {
        status: entry.status,
        statusText: entry.statusText,
        headers: responseHeaders,
        contentType: entry.mimeType,
        body: responseBody.text,
        binary: entry.responseBodyBase64,
        size: entry.size,
        elapsedMs: Math.max(0, entry.time),
        finalUrl: entry.url,
        truncated: responseBody.truncated,
        warnings: entry.error ? [`HAR error: ${entry.error}`] : [],
        bodyTruncated: responseBody.truncated,
      },
    };
  });
}

/** Convenience helper: parse + convert in one call. */
export function harToWorkbenchEntries(
  input: string | unknown,
  options: HarParseOptions & { limit?: number } = {},
): { entries: WorkbenchHistoryEntryLike[]; parsed: HarParseResult } {
  const parsed = parseHar(input, options);
  return {
    entries: harToWorkbenchHistory(parsed, options.limit ?? WORKBENCH_HISTORY_LIMIT),
    parsed,
  };
}

export { bytesToBase64, base64ToBytes };
