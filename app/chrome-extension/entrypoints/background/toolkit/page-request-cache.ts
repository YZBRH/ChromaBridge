/**
 * Short-lived, per-tab capture of the current page's main-document request
 * (method, URL, real request headers and body) so the workbench "读取当前页"
 * can restore a complete request instead of only the visible URL.
 *
 * Capture is inert unless a read-current-page session has been armed for the
 * tab (`startPageRequestCapture`); outside a session nothing is stored. Sessions
 * are short (60 s default, 120 s maximum), stop as soon as a read succeeds, and
 * are removed on tab close and at the start of the next main-frame navigation.
 * Headers and bodies are stored verbatim (bounded by byte caps).
 */

import { writeToolkitSessionEntry, touchToolkitSessionKey } from './session-store';

export interface CachedPageRequest {
  tabId: number;
  url: string;
  method: string;
  headers: Array<{ name: string; value: string }>;
  bodyText: string;
  bodyBase64?: string;
  binary?: boolean;
  /** True when the persisted body was capped before storage. */
  bodyTruncated?: boolean;
  timestamp: number;
  /** Epoch ms after which the record must not be served or kept. */
  expiresAt: number;
}

export interface PageRequestCaptureSession {
  tabId: number;
  startedAt: number;
  expiresAt: number;
}

export interface PageRequestCaptureOptions {
  /** Session lifetime; clamped to [5 s, 120 s]. Defaults to 60 s. */
  ttlMs?: number;
}

const DEFAULT_SESSION_TTL_MS = 60_000;
const MIN_SESSION_TTL_MS = 5_000;
const MAX_SESSION_TTL_MS = 120_000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BASE64_BYTES = 3 * 1024 * 1024;
/** Cap for a body written to storage.session. */
const MAX_PERSISTED_BODY_BYTES = 256 * 1024;
const MAX_TRACKED_TABS = 8;
const MAX_TRACKED_REQUESTS = 16;
const STORAGE_PREFIX = 'cmp.pageRequest.';

const sessions = new Map<number, PageRequestCaptureSession>();
const sessionTimers = new Map<number, ReturnType<typeof setTimeout>>();
const byTab = new Map<number, CachedPageRequest>();
const byRequest = new Map<string, CachedPageRequest>();
/** Serialize storage writes per tab so a navigation clear cannot race a set. */
const storageChains = new Map<number, Promise<void>>();
let installed = false;
/** Last session-storage budget/quota failure, surfaced to the workbench. */
let lastStorageError = '';

/** Session-storage diagnostics for the page-request cache. */
export function getPageRequestCacheDiagnostics(): { lastError: string } {
  return { lastError: lastStorageError };
}

function sessionKey(tabId: number): string {
  return `${STORAGE_PREFIX}${tabId}`;
}

function clampTtl(ttlMs: number | undefined): number {
  if (!Number.isFinite(ttlMs)) return DEFAULT_SESSION_TTL_MS;
  return Math.min(MAX_SESSION_TTL_MS, Math.max(MIN_SESSION_TTL_MS, Number(ttlMs)));
}

function clearSessionTimer(tabId: number): void {
  const timer = sessionTimers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    sessionTimers.delete(tabId);
  }
}

function scheduleSessionExpiry(session: PageRequestCaptureSession): void {
  clearSessionTimer(session.tabId);
  const delay = Math.max(0, session.expiresAt - Date.now());
  const timer = setTimeout(() => {
    // A newer session may have replaced this one; only expire the exact one.
    if (sessionTimers.get(session.tabId) !== timer) return;
    sessionTimers.delete(session.tabId);
    if (sessions.get(session.tabId) === session) expireSession(session.tabId);
  }, delay);
  // Do not keep a Node test process (or an idle worker) alive for a timer.
  (timer as unknown as { unref?: () => void }).unref?.();
  sessionTimers.set(session.tabId, timer);
}

function dropRequestEntries(tabId: number): void {
  for (const [requestId, record] of byRequest) {
    if (record.tabId === tabId) byRequest.delete(requestId);
  }
}

function boundRequestEntries(): void {
  while (byRequest.size > MAX_TRACKED_REQUESTS) {
    const oldest = byRequest.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    byRequest.delete(oldest);
  }
}

function enqueueStorage(tabId: number, task: () => Promise<void>): void {
  const previous = storageChains.get(tabId) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(task)
    .catch(() => undefined);
  storageChains.set(tabId, next);
  void next.finally(() => {
    if (storageChains.get(tabId) === next) storageChains.delete(tabId);
  });
}

function removePersisted(tabId: number): void {
  enqueueStorage(tabId, () =>
    chrome.storage.session.remove(sessionKey(tabId)).then(() => undefined),
  );
}

/**
 * Purge records written by the pre-session-gating implementation (no
 * `expiresAt`) or already expired. storage.session can survive an extension
 * update.
 */
function purgeStaleRecords(): void {
  void (async () => {
    try {
      const all = await chrome.storage.session.get(null);
      const stale = Object.entries(all || {})
        .filter(([key, value]) => {
          if (!key.startsWith(STORAGE_PREFIX)) return false;
          const record = value as Partial<CachedPageRequest> | undefined;
          return !record || typeof record.expiresAt !== 'number' || record.expiresAt <= Date.now();
        })
        .map(([key]) => key);
      if (stale.length) await chrome.storage.session.remove(stale);
    } catch {
      // ignore
    }
  })();
}

/** Wait until all queued per-tab storage writes have settled. */
export async function flushPageRequestStorage(): Promise<void> {
  while (storageChains.size) {
    await Promise.allSettled([...storageChains.values()]);
  }
}

function contentTypeOf(headers: Array<{ name: string; value: string }>): string {
  const found = headers.find((header) => header.name.toLowerCase() === 'content-type');
  return found?.value ?? '';
}

interface PersistedBody {
  bodyText: string;
  bodyBase64?: string;
  binary?: boolean;
  bodyTruncated?: boolean;
}

function bodyForPersistence(record: CachedPageRequest): PersistedBody {
  let bodyText = record.bodyText || '';
  let bodyBase64 = record.bodyBase64;
  let bodyTruncated = record.bodyTruncated === true;

  if (bodyText.length > MAX_PERSISTED_BODY_BYTES) {
    bodyText = bodyText.slice(0, MAX_PERSISTED_BODY_BYTES);
    bodyTruncated = true;
  }
  if (bodyBase64 && bodyBase64.length > MAX_PERSISTED_BODY_BYTES) {
    bodyBase64 = bodyBase64.slice(0, MAX_PERSISTED_BODY_BYTES);
    bodyTruncated = true;
  }
  return { bodyText, bodyBase64, binary: record.binary, bodyTruncated };
}

function persistedCopy(record: CachedPageRequest): CachedPageRequest {
  return {
    ...record,
    headers: record.headers.map((header) => ({ ...header })),
    ...bodyForPersistence(record),
  };
}

function persist(record: CachedPageRequest): void {
  const copy = persistedCopy(record);
  const key = sessionKey(record.tabId);
  enqueueStorage(record.tabId, async () => {
    const result = await writeToolkitSessionEntry(key, copy, { protectKeys: [key] });
    if (!result.ok) {
      lastStorageError = String(result.error || '会话存储写入失败');
    } else {
      lastStorageError = '';
    }
  });
}

function remember(record: CachedPageRequest): void {
  // Touch the entry so Map insertion order doubles as a recency list.
  byTab.delete(record.tabId);
  byTab.set(record.tabId, record);
  while (byTab.size > MAX_TRACKED_TABS) {
    const oldest = byTab.keys().next().value as number | undefined;
    if (oldest === undefined) break;
    byTab.delete(oldest);
    const session = sessions.get(oldest);
    if (session) {
      sessions.delete(oldest);
      clearSessionTimer(oldest);
    }
    removePersisted(oldest);
    dropRequestEntries(oldest);
  }
}

function expireSession(tabId: number): void {
  sessions.delete(tabId);
  clearSessionTimer(tabId);
  byTab.delete(tabId);
  dropRequestEntries(tabId);
  removePersisted(tabId);
}

function activeSession(tabId: number): PageRequestCaptureSession | null {
  const session = sessions.get(tabId);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    expireSession(tabId);
    return null;
  }
  return session;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function requestBody(details: chrome.webRequest.WebRequestBodyDetails): {
  text: string;
  base64?: string;
  binary?: boolean;
} {
  const body = details.requestBody;
  if (!body) return { text: '' };
  // Prefer the exact wire bytes (multipart/forms keep their original encoding);
  // formData is only a fallback when Chrome does not expose raw bytes.
  const parts: Uint8Array[] = [];
  for (const item of body.raw || []) {
    if (item.bytes) parts.push(new Uint8Array(item.bytes));
  }
  if (!parts.length) {
    if (body.formData) {
      const params = new URLSearchParams();
      for (const [name, values] of Object.entries(body.formData)) {
        for (const value of values) params.append(name, value);
      }
      return { text: params.toString() };
    }
    return { text: '' };
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const limit = Math.min(total, MAX_BODY_BYTES);
  const merged = new Uint8Array(limit);
  let offset = 0;
  for (const part of parts) {
    if (offset >= limit) break;
    const take = Math.min(part.length, limit - offset);
    merged.set(part.subarray(0, take), offset);
    offset += take;
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(merged) };
  } catch {
    return {
      text: '',
      base64: bytesToBase64(merged.subarray(0, MAX_BODY_BASE64_BYTES)),
      binary: true,
    };
  }
}

function captureRecord(
  tabId: number,
  session: PageRequestCaptureSession,
  details: chrome.webRequest.WebRequestBodyDetails,
): CachedPageRequest {
  const body = requestBody(details);
  return {
    tabId,
    url: details.url,
    method: details.method,
    headers: [],
    bodyText: body.text,
    bodyBase64: body.base64,
    binary: body.binary,
    timestamp: Date.now(),
    expiresAt: session.expiresAt,
  };
}

/**
 * Arm a short-lived capture for one tab. Must be called from an explicit
 * read-current-page request; the capture hooks stay inert otherwise.
 */
export function startPageRequestCapture(
  tabId: number,
  options: PageRequestCaptureOptions = {},
): PageRequestCaptureSession {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('无效的标签页');
  const ttlMs = clampTtl(options.ttlMs);
  const now = Date.now();
  const session: PageRequestCaptureSession = {
    tabId,
    startedAt: now,
    expiresAt: now + ttlMs,
  };

  const existing = byTab.get(tabId);
  if (existing) {
    existing.expiresAt = session.expiresAt;
    persist(existing);
  }

  sessions.set(tabId, session);
  scheduleSessionExpiry(session);
  return session;
}

/** Disarm capture for a tab and drop every captured byte immediately. */
export function stopPageRequestCapture(tabId: number): void {
  sessions.delete(tabId);
  clearSessionTimer(tabId);
  byTab.delete(tabId);
  dropRequestEntries(tabId);
  removePersisted(tabId);
}

export function isPageRequestCaptureActive(tabId: number): boolean {
  return activeSession(tabId) !== null;
}

export function getPageRequestCaptureSession(tabId: number): PageRequestCaptureSession | null {
  return activeSession(tabId);
}

/** Used when a tab navigates or closes: drop everything for that tab. */
export function clearTabPageRequestCache(tabId: number): void {
  byTab.delete(tabId);
  dropRequestEntries(tabId);
  removePersisted(tabId);
}

export function installPageRequestCache(): void {
  if (installed) return;
  installed = true;

  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId < 0 || details.type !== 'main_frame') return;
      // A new main-frame request means the previous document is gone; never
      // keep its body around, even when this navigation is not captured.
      byTab.delete(details.tabId);
      dropRequestEntries(details.tabId);
      void enqueueStorage(details.tabId, () =>
        chrome.storage.session.remove(sessionKey(details.tabId)).then(() => undefined),
      );

      const session = activeSession(details.tabId);
      if (!session) return;
      const record = captureRecord(details.tabId, session, details);
      byRequest.set(details.requestId, record);
      boundRequestEntries();
      remember(record);
      persist(record);
    },
    { urls: ['<all_urls>'], types: ['main_frame'] },
    ['requestBody'],
  );

  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0 || details.type !== 'main_frame') return;
      // Headers are only ever captured during an explicit, per-tab session.
      const session = activeSession(details.tabId);
      if (!session) return;
      let record = byRequest.get(details.requestId);
      if (!record || record.tabId !== details.tabId) {
        record = {
          tabId: details.tabId,
          url: details.url,
          method: details.method,
          headers: [],
          bodyText: '',
          timestamp: Date.now(),
          expiresAt: session.expiresAt,
        };
      }
      record.headers = (details.requestHeaders || [])
        .filter((header) => header.name && !header.name.startsWith(':'))
        .map((header) => ({ name: header.name, value: String(header.value ?? '') }));
      record.url = details.url;
      record.method = details.method;
      record.expiresAt = session.expiresAt;
      byRequest.set(details.requestId, record);
      boundRequestEntries();
      remember(record);
      persist(record);
    },
    { urls: ['<all_urls>'], types: ['main_frame'] },
    ['requestHeaders', 'extraHeaders'],
  );

  // Headers (and therefore the useful part of the capture) are only needed
  // until the read; stop holding the request-id copy as soon as the request
  // settles.
  chrome.webRequest.onCompleted.addListener(
    (details) => {
      byRequest.delete(details.requestId);
    },
    { urls: ['<all_urls>'], types: ['main_frame'] },
  );
  try {
    chrome.webRequest.onErrorOccurred.addListener(
      (details) => {
        byRequest.delete(details.requestId);
      },
      { urls: ['<all_urls>'], types: ['main_frame'] },
    );
  } catch {
    // Optional in older Chrome builds.
  }

  chrome.tabs.onRemoved.addListener((tabId) => {
    sessions.delete(tabId);
    clearSessionTimer(tabId);
    byTab.delete(tabId);
    dropRequestEntries(tabId);
    removePersisted(tabId);
  });
  try {
    chrome.tabs.onReplaced.addListener((_added, removed) => {
      sessions.delete(removed);
      clearSessionTimer(removed);
      byTab.delete(removed);
      dropRequestEntries(removed);
      removePersisted(removed);
    });
  } catch {
    // Optional.
  }

  // Drop the previous document before the new request is captured. Chrome
  // fires onBeforeNavigate before onBeforeRequest for the navigation.
  try {
    chrome.webNavigation.onBeforeNavigate.addListener((details) => {
      if (details.frameId !== 0) return;
      clearTabPageRequestCache(details.tabId);
    });
  } catch {
    // webNavigation is already used by the toolkit; keep capture working even
    // if a stripped-down host lacks it.
  }

  purgeStaleRecords();
}

function cloneRequest(record: CachedPageRequest): CachedPageRequest {
  return {
    ...record,
    headers: record.headers.map((header) => ({ ...header })),
  };
}

export async function getCachedPageRequest(
  tabId: number,
  url?: string,
): Promise<{ request: CachedPageRequest; urlMatched: boolean } | null> {
  let record = byTab.get(tabId);
  if (!record) {
    try {
      const key = sessionKey(tabId);
      const stored = await chrome.storage.session.get(key);
      const saved = stored?.[key] as CachedPageRequest | undefined;
      if (saved && saved.tabId === tabId && saved.url) {
        record = saved;
        touchToolkitSessionKey(key);
        remember(saved);
      }
    } catch {
      // ignore
    }
  }
  if (!record) return null;
  if (!record.expiresAt || record.expiresAt <= Date.now()) {
    // The record outlived its capture session: drop it instead of serving a
    // stale body/header set.
    clearTabPageRequestCache(tabId);
    return null;
  }
  const request = cloneRequest(record);
  if (!url) return { request, urlMatched: true };
  try {
    const a = new URL(record.url);
    const b = new URL(url);
    a.hash = '';
    b.hash = '';
    if (a.href === b.href) return { request, urlMatched: true };
    // Same document with an SPA query/hash change: headers/body still belong to
    // the initial document load, but the current address bar URL should win.
    if (a.origin === b.origin && a.pathname === b.pathname) {
      return { request, urlMatched: false };
    }
  } catch {
    // fall through
  }
  return null;
}
