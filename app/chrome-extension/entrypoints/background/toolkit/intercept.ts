import { cdpSessionManager } from '@/utils/cdp-session-manager';
import {
  base64ToBytes,
  bytesToBase64,
  cleanHeaderPairs,
  decodeBodyBase64,
  textToBase64,
  type HeaderPair,
} from '@/common/toolkit/http';
import { acquireKeepalive } from '../keepalive-manager';
import { writeToolkitSessionEntry, touchToolkitSessionKey } from './session-store';

const OWNER = 'toolkit-intercept';
const MAX_QUEUE = 50;
const SNAPSHOT_PREFIX = 'tk-intercept:';
/** Largest response body the interceptor will prefetch into memory. */
const MAX_PREFETCH_BYTES = 1_000_000;
/** Binary-ish content types are never worth base64 prefetching for the editor. */
const BINARY_BODY_TYPE_RE =
  /^(?:image|audio|video|font)\/|^application\/(?:octet-stream|pdf|zip|gzip|x-gzip|x-tar|x-rar-compressed|x-7z-compressed|wasm|protobuf)/i;

export interface InterceptRecord {
  id: string;
  tabId: number;
  stage: 'request' | 'response';
  method: string;
  url: string;
  resourceType?: string;
  requestHeaders: HeaderPair[];
  /** Base64 request body when present. */
  requestBody?: string;
  responseStatus?: number;
  responseStatusText?: string;
  responseHeaders?: HeaderPair[];
  /** Base64 response body when captured. */
  responseBody?: string;
  /** Async body prefetch state for paused responses. */
  bodyState?: 'pending' | 'ready' | 'skipped';
  pausedAt: number;
}

export type InterceptMode = 'manual' | 'auto';
export type InterceptAction = 'hijack' | 'forward';

export interface InterceptRule {
  id: string;
  enabled: boolean;
  pattern: string;
  action: InterceptAction;
}

export interface InterceptTrafficEntry {
  id: string;
  method: string;
  url: string;
  resourceType?: string;
  stage: 'request' | 'response';
  status?: number;
  statusText?: string;
  at: number;
}

export interface InterceptSession {
  tabId: number;
  urlPattern: string;
  interceptResponse: boolean;
  mode: InterceptMode;
  rules: InterceptRule[];
  excludeHosts: string[];
  methods: string[];
  resourceTypes: string[];
  queue: InterceptRecord[];
  traffic: InterceptTrafficEntry[];
  dropped: number;
  autoForwarded: number;
}

const sessions = new Map<number, InterceptSession>();
let listenerInstalled = false;
/** Last session-storage budget/quota failure, surfaced in intercept status. */
let lastPersistError = '';

/**
 * Hold an SW keepalive while any intercept session is active, so a paused
 * request cannot be abandoned by the service worker going idle. Released when
 * the last session stops.
 */
let keepaliveRelease: (() => void) | null = null;

function holdInterceptKeepalive(): void {
  if (keepaliveRelease) return;
  keepaliveRelease = acquireKeepalive('toolkit-intercept');
}

function releaseInterceptKeepaliveIfIdle(): void {
  if (!keepaliveRelease || sessions.size > 0) return;
  keepaliveRelease();
  keepaliveRelease = null;
}

function broadcast(payload: Record<string, unknown>): void {
  void chrome.runtime.sendMessage(payload).catch(() => undefined);
}

async function persist(tabId: number): Promise<void> {
  const session = sessions.get(tabId);
  const key = `${SNAPSHOT_PREFIX}${tabId}`;
  try {
    if (!session) {
      await chrome.storage.session.remove(key);
      return;
    }
    // Never write body blobs to storage.session: a handful of large bodies can
    // blow the quota. Keep the editable metadata/headers so a reopened panel is
    // still usable; live bodies remain available from the in-memory queue.
    const queue = session.queue.map((record) => {
      const { requestBody, responseBody, ...meta } = record;
      return {
        ...meta,
        hasRequestBody: !!requestBody,
        hasResponseBody: !!responseBody,
      };
    });
    const result = await writeToolkitSessionEntry(
      key,
      {
        tabId,
        urlPattern: session.urlPattern,
        interceptResponse: session.interceptResponse,
        mode: session.mode,
        rules: session.rules,
        excludeHosts: session.excludeHosts,
        methods: session.methods,
        resourceTypes: session.resourceTypes,
        dropped: session.dropped,
        autoForwarded: session.autoForwarded,
        queue,
        traffic: session.traffic,
        updatedAt: Date.now(),
      },
      { protectKeys: [key] },
    );
    if (!result.ok) {
      lastPersistError = String(result.error || '会话存储写入失败');
    } else {
      lastPersistError = '';
    }
  } catch {
    // Snapshots are a convenience for reopening the panel.
  }
}

/** Session-storage diagnostics, surfaced with the intercept session list. */
export function getInterceptDiagnostics(): { lastError: string } {
  return { lastError: lastPersistError };
}

function publicSession(session: InterceptSession | null) {
  if (!session) return null;
  return {
    tabId: session.tabId,
    urlPattern: session.urlPattern,
    interceptResponse: session.interceptResponse,
    mode: session.mode,
    rules: session.rules,
    excludeHosts: session.excludeHosts,
    methods: session.methods,
    resourceTypes: session.resourceTypes,
    dropped: session.dropped,
    autoForwarded: session.autoForwarded,
    traffic: session.traffic,
    paused: session.queue.length,
  };
}

async function continueRecord(
  record: InterceptRecord,
  stage: 'request' | 'response',
): Promise<void> {
  if (stage === 'response') {
    await cdpSessionManager.sendCommand(record.tabId, 'Fetch.continueResponse', {
      requestId: record.id,
    });
  } else {
    await cdpSessionManager.sendCommand(record.tabId, 'Fetch.continueRequest', {
      requestId: record.id,
    });
  }
}

/**
 * CDP returns request headers as a name→value object map, while response
 * headers are an {name,value} array. Normalise both so the editor and an
 * unchanged forward preserve the original request.
 */
export function headersFromParams(raw: unknown): HeaderPair[] {
  if (Array.isArray(raw)) {
    return raw
      .filter((header): header is { name: string; value: string } => {
        return !!header && typeof header.name === 'string' && typeof header.value === 'string';
      })
      .map((header) => ({ name: header.name, value: header.value }));
  }
  if (raw && typeof raw === 'object') {
    return Object.entries(raw as Record<string, unknown>)
      .filter(([name, value]) => !!name && value !== undefined && value !== null)
      .map(([name, value]) => ({ name, value: String(value) }));
  }
  return [];
}

/** Pull `charset=` out of a Content-Type header, if the record carries one. */
function charsetFromHeaders(headers?: HeaderPair[]): string {
  if (!Array.isArray(headers)) return '';
  const contentType =
    headers.find((header) => header.name.toLowerCase() === 'content-type')?.value || '';
  return /charset=["']?([\w-]+)/i.exec(contentType)?.[1] || '';
}

function ensureListener(): void {
  if (listenerInstalled) return;
  listenerInstalled = true;
  chrome.debugger.onEvent.addListener((source, method, params: any) => {
    if (method !== 'Fetch.requestPaused') return;
    void handlePaused(source.tabId ?? -1, params).catch(async () => {
      // Never leave a request hanging.
      try {
        if (params?.responseStatusCode !== undefined) {
          await cdpSessionManager.sendCommand(source.tabId ?? -1, 'Fetch.continueResponse', {
            requestId: params?.requestId,
          });
        } else if (params?.requestId) {
          await cdpSessionManager.sendCommand(source.tabId ?? -1, 'Fetch.continueRequest', {
            requestId: params.requestId,
          });
        }
      } catch {
        // ignore
      }
    });
  });
  chrome.debugger.onDetach.addListener((source) => {
    // External detach (DevTools opened, tab crashed, user cancelled): clean up
    // the session so the panel does not stay stuck in a "running" state.
    const tabId = source.tabId;
    if (typeof tabId !== 'number' || !sessions.has(tabId)) return;
    void stopIntercept(tabId, 'debugger-detached').catch(() => undefined);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void stopIntercept(tabId, 'tab-closed');
  });
  // Keep interception scoped to the tab the user is looking at even when the
  // sidepanel intercept view is not mounted (closed, or toolkit home/back).
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void stopInterceptsAfterTabSwitch(tabId);
  });
}

async function stopInterceptsAfterTabSwitch(activeTabId: number): Promise<void> {
  if (!sessions.size) return;
  const active = await chrome.tabs.get(activeTabId).catch(() => null);
  if (!active) return;
  for (const tabId of Array.from(sessions.keys())) {
    if (tabId === activeTabId) continue;
    const target = await chrome.tabs.get(tabId).catch(() => null);
    if (target && target.windowId === active.windowId) {
      await stopIntercept(tabId, 'tab-switched').catch(() => undefined);
    }
  }
}

export function requestBodyBase64(request: any): string | undefined {
  // postDataEntries is lossless; postData can drop invalid UTF-8 bytes while
  // still looking like a plain string, so prefer the entries whenever present.
  const entries = Array.isArray(request?.postDataEntries) ? request.postDataEntries : [];
  const chunks = entries
    .map((entry: any) =>
      typeof entry?.bytes === 'string' ? base64ToBytes(entry.bytes) : new Uint8Array(),
    )
    .filter((chunk: Uint8Array) => chunk.byteLength > 0);
  if (!chunks.length) {
    return typeof request?.postData === 'string' && request.postData
      ? textToBase64(request.postData)
      : undefined;
  }
  const total = chunks.reduce((sum: number, chunk: Uint8Array) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytesToBase64(merged);
}

function wildcardMatch(pattern: string, value: string): boolean {
  let h = 0;
  let p = 0;
  let star = -1;
  let mark = 0;
  while (h < value.length) {
    if (p < pattern.length && (pattern[p] === value[h] || pattern[p] === '?')) {
      h += 1;
      p += 1;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p;
      p += 1;
      mark = h;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      h = mark;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p += 1;
  return p === pattern.length;
}

/**
 * Yakit-like contains semantics: no `*` means `*value*`; a pattern with `*`
 * but no leading `*`/scheme (e.g. `/api/*`) is anchored with a leading star.
 */
export function normalizeInterceptPattern(raw: string): string {
  const pattern = String(raw || '').trim() || '*';
  if (pattern === '*') return '*';
  if (!pattern.includes('*')) return `*${pattern}*`;
  if (pattern.startsWith('*') || /^https?:\/\//i.test(pattern)) return pattern;
  return `*${pattern}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** Yakit-style decision: filters first, then the first matching rule. */
function interceptDecision(
  session: InterceptSession,
  url: string,
  method: string,
  resourceType: string,
): InterceptAction {
  const host = hostOf(url);
  if (session.excludeHosts.some((item) => item && (host === item || host.endsWith(`.${item}`)))) {
    return 'forward';
  }
  if (session.methods.length && !session.methods.includes(method.toUpperCase())) return 'forward';
  if (
    session.resourceTypes.length &&
    resourceType &&
    !session.resourceTypes.includes(resourceType.toLowerCase())
  ) {
    return 'forward';
  }
  for (const rule of session.rules) {
    if (!rule.enabled || !rule.pattern.trim()) continue;
    if (wildcardMatch(normalizeInterceptPattern(rule.pattern), url)) return rule.action;
  }
  return session.mode === 'manual' ? 'hijack' : 'forward';
}

function isEventStreamResponse(params: any): boolean {
  const headers: Array<{ name?: string; value?: string }> = Array.isArray(params?.responseHeaders)
    ? params.responseHeaders
    : [];
  return headers.some(
    (header) =>
      String(header?.name || '').toLowerCase() === 'content-type' &&
      /event-stream/i.test(String(header?.value || '')),
  );
}

/**
 * Do not Fetch.getResponseBody for payloads we would never show in the editor:
 * a declared huge body or a binary content type. The request stays paused so
 * the user can still forward it untouched.
 */
function shouldSkipBodyPrefetch(params: any): boolean {
  const headers: Array<{ name?: string; value?: string }> = Array.isArray(params?.responseHeaders)
    ? params.responseHeaders
    : [];
  let contentLength = -1;
  let contentType = '';
  for (const header of headers) {
    const name = String(header?.name || '').toLowerCase();
    if (name === 'content-length') {
      const value = Number(String(header?.value ?? '').trim());
      if (Number.isFinite(value)) contentLength = value;
    } else if (name === 'content-type') {
      contentType = String(header?.value || '');
    }
  }
  if (contentLength > MAX_PREFETCH_BYTES) return true;
  return BINARY_BODY_TYPE_RE.test(contentType.trim());
}

/** A finite chunked body resolves quickly; an endless stream must not block. */
function bodyPrefetchTimeout<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('body prefetch timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function handlePaused(tabId: number, params: any): Promise<void> {
  const session = sessions.get(tabId);
  if (!session || !params?.requestId) {
    // Interception was stopped while requests were in flight; release them.
    if (params?.responseStatusCode !== undefined) {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.continueResponse', {
        requestId: params.requestId,
      });
    } else {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.continueRequest', {
        requestId: params.requestId,
      });
    }
    return;
  }
  if (session.queue.length >= MAX_QUEUE) {
    session.dropped += 1;
    await continueRecord(
      {
        id: params.requestId,
        tabId,
        stage: params.responseStatusCode !== undefined ? 'response' : 'request',
        method: '',
        url: '',
        requestHeaders: [],
        pausedAt: Date.now(),
      },
      params.responseStatusCode !== undefined ? 'response' : 'request',
    );
    await persist(tabId);
    broadcast({ type: 'tk_intercept_event', kind: 'dropped', tabId, dropped: session.dropped });
    return;
  }

  const request = params.request ?? {};
  if (!/^https?:/i.test(String(request.url ?? ''))) {
    // Never pause extension/DevTools resources, even when the filter is `*`.
    await continueRecord(
      {
        id: params.requestId,
        tabId,
        stage: params.responseStatusCode !== undefined ? 'response' : 'request',
        method: '',
        url: '',
        requestHeaders: [],
        pausedAt: Date.now(),
      },
      params.responseStatusCode !== undefined ? 'response' : 'request',
    );
    return;
  }
  const isResponse = params.responseStatusCode !== undefined;
  if (
    interceptDecision(
      session,
      String(request.url ?? ''),
      String(request.method ?? 'GET'),
      String(params.resourceType ?? ''),
    ) === 'forward'
  ) {
    await continueRecord(
      {
        id: params.requestId,
        tabId,
        stage: isResponse ? 'response' : 'request',
        method: '',
        url: '',
        requestHeaders: [],
        pausedAt: Date.now(),
      },
      isResponse ? 'response' : 'request',
    );
    // Count auto-forwarded requests, not both request and response stages.
    if (!isResponse) {
      session.autoForwarded += 1;
      const trafficEntry: InterceptTrafficEntry = {
        id: String(params.requestId),
        method: String(request.method ?? 'GET'),
        url: String(request.url ?? ''),
        resourceType: params.resourceType ? String(params.resourceType) : undefined,
        stage: isResponse ? 'response' : 'request',
        status: isResponse ? Number(params.responseStatusCode) : undefined,
        statusText: isResponse ? String(params.responseStatusText ?? '') : undefined,
        at: Date.now(),
      };
      const existing = session.traffic.findIndex((item) => item.id === trafficEntry.id);
      if (existing >= 0) session.traffic.splice(existing, 1, trafficEntry);
      else session.traffic.push(trafficEntry);
      if (session.traffic.length > 200) session.traffic.splice(0, session.traffic.length - 200);
      broadcast({
        type: 'tk_intercept_event',
        kind: 'auto-forwarded',
        tabId,
        autoForwarded: session.autoForwarded,
        trafficEntry,
      });
      if (session.autoForwarded % 10 === 0) await persist(tabId);
    }
    return;
  }
  const record: InterceptRecord = {
    id: String(params.requestId),
    tabId,
    stage: isResponse ? 'response' : 'request',
    method: String(request.method ?? 'GET'),
    url: String(request.url ?? ''),
    resourceType: params.resourceType ? String(params.resourceType) : undefined,
    requestHeaders: headersFromParams(request.headers),
    requestBody: requestBodyBase64(request),
    responseStatus: isResponse ? Number(params.responseStatusCode) : undefined,
    responseStatusText: isResponse ? String(params.responseStatusText ?? '') : undefined,
    responseHeaders: isResponse ? headersFromParams(params.responseHeaders) : undefined,
    ...(isResponse ? { bodyState: 'pending' as const } : {}),
    pausedAt: Date.now(),
  };

  // Queue first: Fetch.getResponseBody only resolves after the body is complete,
  // so streaming/SSE responses would otherwise hang invisible and unreleasable.
  session.queue.push(record);
  await persist(tabId);
  broadcast({ type: 'tk_intercept_event', kind: 'paused', tabId, record });

  if (isResponse) {
    const skipPrefetch = isEventStreamResponse(params) || shouldSkipBodyPrefetch(params);
    if (skipPrefetch) {
      record.bodyState = 'skipped';
      await persist(tabId);
      broadcast({ type: 'tk_intercept_event', kind: 'body', tabId, record });
    } else {
      void (async () => {
        try {
          const body = (await bodyPrefetchTimeout(
            cdpSessionManager.sendCommand(tabId, 'Fetch.getResponseBody', {
              requestId: record.id,
            }),
          )) as { body?: string; base64Encoded?: boolean } | undefined;
          if (sessions.get(tabId) !== session || !session.queue.includes(record)) return;
          if (body?.body) {
            record.responseBody = body.base64Encoded ? body.body : textToBase64(body.body);
          }
          record.bodyState = 'ready';
        } catch {
          // Endless/streamed body: keep it paused, but let the user forward it
          // unchanged without a 2s+ hang.
          if (sessions.get(tabId) !== session || !session.queue.includes(record)) return;
          record.bodyState = 'skipped';
        }
        await persist(tabId);
        broadcast({ type: 'tk_intercept_event', kind: 'body', tabId, record });
      })();
    }
  }
}

export async function startIntercept(
  tabId: number,
  options: {
    urlPattern?: string;
    interceptResponse?: boolean;
    mode?: InterceptMode;
    rules?: Array<Partial<InterceptRule>>;
    excludeHosts?: string[];
    methods?: string[];
    resourceTypes?: string[];
  } = {},
): Promise<{ session: ReturnType<typeof publicSession> }> {
  ensureListener();
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url || !/^https?:/i.test(tab.url)) {
    throw new Error('只支持 http/https 页面');
  }
  // Normalize server-side too: non-panel callers may send a bare path/value,
  // and Fetch.enable must receive the same contains-style glob the decision
  // logic uses, otherwise the two disagree about what matches.
  const urlPattern =
    normalizeInterceptPattern(String(options.urlPattern || '*')).slice(0, 512) || '*';
  const interceptResponse = options.interceptResponse === true;
  const mode: InterceptMode = options.mode === 'auto' ? 'auto' : 'manual';
  const rules: InterceptRule[] = (options.rules || [])
    .filter((rule) => rule && typeof rule === 'object')
    .slice(0, 50)
    .map((rule, index) => ({
      id: String(rule.id || `rule_${index}`).slice(0, 80),
      enabled: rule.enabled !== false,
      pattern: String(rule.pattern || '').slice(0, 512),
      action: rule.action === 'forward' ? 'forward' : 'hijack',
    }));
  const excludeHosts = (options.excludeHosts || [])
    .map((item) =>
      String(item || '')
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean)
    .slice(0, 100);
  const methods = (options.methods || [])
    .map((item) =>
      String(item || '')
        .trim()
        .toUpperCase(),
    )
    .filter(Boolean)
    .slice(0, 20);
  const resourceTypes = (options.resourceTypes || [])
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 30);
  const hadSession = sessions.has(tabId);
  if (!hadSession) {
    sessions.set(tabId, {
      tabId,
      urlPattern,
      interceptResponse,
      mode,
      rules,
      excludeHosts,
      methods,
      resourceTypes,
      queue: [],
      traffic: [],
      dropped: 0,
      autoForwarded: 0,
    });
  } else {
    const session = sessions.get(tabId)!;
    session.urlPattern = urlPattern;
    session.interceptResponse = interceptResponse;
    session.mode = mode;
    session.rules = rules;
    session.excludeHosts = excludeHosts;
    session.methods = methods;
    session.resourceTypes = resourceTypes;
  }
  await cdpSessionManager.attach(tabId, OWNER);
  if (!hadSession) {
    // A previous run may have left Fetch enabled on this tab (e.g. a crashed
    // worker); clear it so the new patterns fully replace the old ones.
    try {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.disable', {});
    } catch {
      // No active Fetch domain; expected on a fresh attach.
    }
  }
  const patterns: Array<{ urlPattern: string; requestStage: 'Request' | 'Response' }> = [
    { urlPattern, requestStage: 'Request' },
  ];
  if (interceptResponse) patterns.push({ urlPattern, requestStage: 'Response' });
  try {
    await cdpSessionManager.sendCommand(tabId, 'Fetch.enable', { patterns });
  } catch (error) {
    if (!hadSession) {
      sessions.delete(tabId);
      await cdpSessionManager.detach(tabId, OWNER).catch(() => undefined);
    }
    throw error;
  }
  holdInterceptKeepalive();
  await persist(tabId);
  broadcast({ type: 'tk_intercept_event', kind: 'started', tabId });
  return { session: publicSession(sessions.get(tabId) ?? null) };
}

const DRAFT_PREFIX = 'cmp.intercept.draft.';

// The panel writes its unapplied config draft to chrome.storage.session. Clear
// it here as well so a tab switch/close still cleans up when the intercept view
// is not mounted (the panel listeners are gone in that case).
async function clearInterceptDraft(tabId: number): Promise<void> {
  try {
    await chrome.storage.session.remove(`${DRAFT_PREFIX}${tabId}`);
  } catch {
    // storage.session may be unavailable in some contexts.
  }
}

export async function stopIntercept(
  tabId: number,
  reason?: 'tab-switched' | 'tab-closed' | 'debugger-detached',
): Promise<{ stopped: boolean }> {
  await clearInterceptDraft(tabId);
  const session = sessions.get(tabId);
  if (session) {
    // Release anything still paused so pages are not left hanging, then drop
    // the in-memory session before touching the transport (the onDetach
    // listener must not re-enter this function for our own detach).
    for (const record of session.queue) {
      try {
        await continueRecord(record, record.stage);
      } catch {
        // Invalid InterceptionId: already released / tab gone.
      }
    }
    sessions.delete(tabId);
  }
  // Always tear down the transport and snapshot, even when the in-memory
  // session is gone (worker restart or a stale panel stop request). Otherwise
  // Fetch stays enabled and the snapshot keeps resurrecting the panel.
  try {
    await cdpSessionManager.sendCommand(tabId, 'Fetch.disable', {});
  } catch {
    // Tab may be gone.
  }
  try {
    await cdpSessionManager.detach(tabId, OWNER);
  } catch {
    // ignore
  }
  await persist(tabId);
  releaseInterceptKeepaliveIfIdle();
  if (!session) return { stopped: false };
  broadcast({ type: 'tk_intercept_event', kind: 'stopped', tabId, reason });
  return { stopped: true };
}

export async function stopAllIntercepts(): Promise<void> {
  await Promise.all(Array.from(sessions.keys()).map((tabId) => stopIntercept(tabId)));
}

export function listIntercepts(): Array<Record<string, unknown>> {
  return Array.from(sessions.values()).map((session) => ({
    ...publicSession(session),
    queue: session.queue.map((record) => ({
      ...record,
      requestBody: record.requestBody ? { base64: record.requestBody } : undefined,
      responseBody: record.responseBody ? { base64: record.responseBody } : undefined,
    })),
  }));
}

export async function getInterceptSnapshot(tabId: number): Promise<{
  queue: InterceptRecord[];
  traffic: InterceptTrafficEntry[];
  meta: Record<string, unknown>;
} | null> {
  const session = sessions.get(tabId);
  if (session) {
    return {
      queue: session.queue,
      traffic: session.traffic,
      meta: publicSession(session) ?? {},
    };
  }
  try {
    const key = `${SNAPSHOT_PREFIX}${tabId}`;
    const stored = await chrome.storage.session.get(key);
    const snapshot = stored[key] as
      | {
          tabId: number;
          urlPattern: string;
          interceptResponse: boolean;
          dropped: number;
          queue: InterceptRecord[];
          traffic?: InterceptTrafficEntry[];
        }
      | undefined;
    if (!snapshot) return null;
    touchToolkitSessionKey(key);
    return {
      queue: snapshot.queue ?? [],
      traffic: snapshot.traffic ?? [],
      meta: {
        tabId: snapshot.tabId,
        urlPattern: snapshot.urlPattern,
        interceptResponse: snapshot.interceptResponse,
        dropped: snapshot.dropped,
        paused: (snapshot.queue ?? []).length,
        stale: true,
      },
    };
  } catch {
    return null;
  }
}

function findRecord(tabId: number, requestId: string): InterceptRecord | undefined {
  return sessions.get(tabId)?.queue.find((record) => record.id === requestId);
}

async function finishRecord(tabId: number, requestId: string): Promise<void> {
  const session = sessions.get(tabId);
  if (!session) return;
  session.queue = session.queue.filter((record) => record.id !== requestId);
  await persist(tabId);
  broadcast({ type: 'tk_intercept_event', kind: 'resolved', tabId, requestId });
}

/** Filter invalid response headers but keep duplicate names (Set-Cookie/X-Dup). */
function keepResponseHeaderPairs(raw: unknown): HeaderPair[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (header): header is HeaderPair =>
      !!header && typeof header.name === 'string' && typeof header.value === 'string',
  );
}

/** Keep an explicitly supplied Content-Length in sync when the body changes. */
export function syncContentLength(headers: HeaderPair[], bodyText: string): HeaderPair[] {
  const index = headers.findIndex((header) => header.name.toLowerCase() === 'content-length');
  if (index < 0) return headers;
  const next = headers.slice();
  next[index] = {
    ...next[index],
    value: String(new TextEncoder().encode(bodyText).byteLength),
  };
  return next;
}

export async function actOnIntercept(
  tabId: number,
  action: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const requestId = String(payload.requestId ?? '');
  if (action === 'remove') {
    const session = sessions.get(tabId);
    if (session) {
      const record = session.queue.find((item) => item.id === requestId);
      if (record) {
        // A still-queued record is paused in CDP, so dropping it from the queue
        // alone would leave the request hanging forever. Release it first.
        try {
          await continueRecord(record, record.stage);
        } catch {
          // Invalid InterceptionId: already released or the tab went away.
        }
      }
      session.queue = session.queue.filter((item) => item.id !== requestId);
      await persist(tabId);
      broadcast({ type: 'tk_intercept_event', kind: 'removed', tabId });
    }
    return { ok: true };
  }
  const record = findRecord(tabId, requestId);
  if (action !== 'list' && action !== 'snapshot' && !record) {
    throw new Error('请求已不在队列中（可能已超时或拦截已停止）');
  }

  if (action === 'continue_request') {
    const headers = Array.isArray(payload.headers)
      ? cleanHeaderPairs(payload.headers as HeaderPair[])
      : undefined;
    const params: Record<string, unknown> = { requestId };
    if (typeof payload.url === 'string' && payload.url) params.url = payload.url;
    if (typeof payload.method === 'string' && payload.method) params.method = payload.method;
    if (typeof payload.postData === 'string') {
      params.postData = payload.postData ? textToBase64(payload.postData) : '';
      if (headers) params.headers = syncContentLength(headers, payload.postData);
    } else if (headers) {
      params.headers = headers;
    }
    await cdpSessionManager.sendCommand(tabId, 'Fetch.continueRequest', params);
    await finishRecord(tabId, requestId);
    return { ok: true };
  }

  if (action === 'fulfill_request') {
    const headers = keepResponseHeaderPairs(payload.headers);
    const bodyText = typeof payload.body === 'string' ? payload.body : '';
    const phrase = typeof payload.statusText === 'string' ? payload.statusText.slice(0, 128) : '';
    await cdpSessionManager.sendCommand(tabId, 'Fetch.fulfillRequest', {
      requestId,
      responseCode: payload.status === undefined ? 200 : clampStatus(payload.status),
      responseHeaders: syncContentLength(headers, bodyText),
      body: textToBase64(bodyText),
      ...(phrase ? { responsePhrase: phrase } : {}),
    });
    await finishRecord(tabId, requestId);
    return { ok: true };
  }

  if (action === 'continue_response') {
    const current = record as InterceptRecord;
    let headers = Array.isArray(payload.headers)
      ? keepResponseHeaderPairs(payload.headers)
      : (current.responseHeaders ?? []);
    const status =
      payload.status !== undefined ? clampStatus(payload.status) : current.responseStatus;
    const statusText =
      typeof payload.statusText === 'string' ? payload.statusText.slice(0, 128) : undefined;
    const bodyText = typeof payload.body === 'string' ? payload.body : undefined;
    if (bodyText !== undefined) headers = syncContentLength(headers, bodyText);
    const headersChanged =
      JSON.stringify(headers) !== JSON.stringify(current.responseHeaders ?? []);
    const statusChanged = status !== current.responseStatus;
    const statusTextChanged =
      statusText !== undefined && statusText !== (current.responseStatusText ?? '');
    if (!headersChanged && !statusChanged && !statusTextChanged && bodyText === undefined) {
      await cdpSessionManager.sendCommand(tabId, 'Fetch.continueResponse', { requestId });
    } else if (current.bodyState === 'skipped' && bodyText === undefined) {
      // A streamed body was never read: continue with edited status/headers so
      // the live stream is preserved instead of being replaced by an empty body.
      await cdpSessionManager.sendCommand(tabId, 'Fetch.continueResponse', {
        requestId,
        ...(status !== undefined ? { responseCode: status } : {}),
        ...(statusText ? { responsePhrase: statusText } : {}),
        ...(headersChanged ? { responseHeaders: headers } : {}),
      });
    } else {
      const body =
        bodyText !== undefined ? textToBase64(bodyText) : (current.responseBody ?? undefined);
      await cdpSessionManager.sendCommand(tabId, 'Fetch.fulfillRequest', {
        requestId,
        responseCode: status ?? 200,
        responseHeaders: headers,
        ...(body !== undefined ? { body } : {}),
        ...(statusText ? { responsePhrase: statusText } : {}),
      });
    }
    await finishRecord(tabId, requestId);
    return {
      ok: true,
      rewritten: headersChanged || statusChanged || statusTextChanged || bodyText !== undefined,
    };
  }

  if (action === 'drop') {
    await cdpSessionManager.sendCommand(tabId, 'Fetch.failRequest', {
      requestId,
      errorReason: 'Aborted',
    });
    await finishRecord(tabId, requestId);
    return { ok: true };
  }

  if (action === 'decode_body') {
    const base64 = String(payload.base64 ?? '');
    const bytes = base64ToBytes(base64);
    // The caller can pass the Content-Type charset so GBK/Latin-1 bodies are
    // decoded correctly instead of being mistaken for binary UTF-8; otherwise
    // fall back to the charset captured on the paused record's headers.
    const charset =
      (typeof payload.charset === 'string' && payload.charset) ||
      charsetFromHeaders(record?.responseHeaders) ||
      charsetFromHeaders(record?.requestHeaders);
    const decoded = decodeBodyBase64(base64, charset);
    return {
      text: decoded.text,
      binary: decoded.binary,
      size: bytes.byteLength,
    };
  }

  throw new Error(`未知的拦截动作：${action}`);
}

function clampStatus(value: unknown): number {
  const status = Number(value);
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    throw new Error('响应状态码需为 100–599 的整数');
  }
  return status;
}
