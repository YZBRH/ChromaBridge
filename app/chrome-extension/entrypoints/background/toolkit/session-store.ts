/**
 * Budgeted writes for the toolkit's chrome.storage.session entries.
 *
 * `chrome.storage.session` is a single ~10 MB bucket shared by tech snapshots,
 * captured page headers, the workbench page-request cache and intercept
 * snapshots. A single oversized entry used to consume the whole bucket while
 * every write swallowed the quota error, so later writes silently vanished.
 *
 * This helper enforces a per-entry cap and a global toolkit cap (kept below the
 * hard session quota so non-toolkit keys still fit), measures before writing,
 * evicts least-recently-used *toolkit* entries when needed, and reports every
 * rejection/failure to the caller so modules can surface it in their status.
 */

/** Toolkit-owned prefixes; only keys under these are candidates for eviction. */
export const TOOLKIT_SESSION_PREFIXES = [
  'tk-tech-headers:',
  'tk-tech:',
  'cmp.pageRequest.',
  'tk-intercept:',
  'cmp.intercept.draft.',
] as const;

/**
 * Leave ~2 MB of the ~10 MB session quota for non-toolkit keys and the
 * storage metadata overhead.
 */
export const SESSION_STORE_GLOBAL_LIMIT_BYTES = 8 * 1024 * 1024;

/**
 * A single entry may not consume the shared bucket. Large enough for a
 * page-request capture (2 MB body limit) plus headers, small enough that one
 * pathological entry cannot starve every other toolkit feature.
 */
export const SESSION_STORE_PER_KEY_LIMIT_BYTES = 3 * 1024 * 1024;

/** Cap the in-memory recency index so a long-lived worker cannot grow forever. */
const MAX_TRACKED_KEYS = 512;

const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(text: string): number {
  if (encoder) return encoder.encode(text).byteLength;
  // Fallback for stripped-down hosts; storage quota is measured per character
  // for ASCII keys, which is close enough for a budget guard.
  return text.length;
}

/** Byte size Chrome counts for a key + JSON value pair. */
export function estimateSessionEntryBytes(key: string, value: unknown): number {
  let json: string;
  try {
    const serialized = JSON.stringify(value);
    // chrome.storage cannot store undefined; treat it as an empty entry.
    json = serialized === undefined ? '' : serialized;
  } catch {
    // Circular values are rejected by chrome.storage anyway. Report Infinity so
    // the caller refuses the write instead of attempting it.
    return Number.POSITIVE_INFINITY;
  }
  return utf8ByteLength(key) + utf8ByteLength(json);
}

export function isToolkitSessionKey(key: string): boolean {
  return TOOLKIT_SESSION_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export type SessionStoreFailureReason = 'per-key-limit' | 'global-limit' | 'quota' | 'storage';

export interface SessionStoreFailure {
  key: string;
  bytes: number;
  reason: SessionStoreFailureReason;
  error: string;
  at: number;
}

export interface SessionWriteOptions {
  /** Keys that must survive this write (the written key is always protected). */
  protectKeys?: string[];
  perKeyLimitBytes?: number;
  globalLimitBytes?: number;
  /** Injected clock for deterministic tests. */
  now?: number;
}

export interface SessionWriteResult {
  ok: boolean;
  key: string;
  bytes: number;
  /** Keys removed to make room. */
  evicted: string[];
  reason?: SessionStoreFailureReason;
  error?: string;
}

let lastFailure: SessionStoreFailure | null = null;
const failureListeners = new Set<(failure: SessionStoreFailure) => void>();

/** Last budget/quota failure; surfaced by toolkit status/diagnostics. */
export function getLastSessionStoreFailure(): SessionStoreFailure | null {
  return lastFailure;
}

export function onSessionStoreFailure(
  listener: (failure: SessionStoreFailure) => void,
): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

function reportFailure(failure: SessionStoreFailure): void {
  lastFailure = failure;
  for (const listener of failureListeners) {
    try {
      listener(failure);
    } catch {
      // A diagnostic listener must never break the write path.
    }
  }
}

/**
 * In-memory recency index. storage.session has no timestamps, so entries that
 * predate this worker fall back to their embedded timestamp (or their
 * enumeration order) until they are touched here.
 */
const touchOrder = new Map<string, number>();

function noteTouched(key: string, now: number): void {
  touchOrder.delete(key);
  touchOrder.set(key, now);
  while (touchOrder.size > MAX_TRACKED_KEYS) {
    const oldest = touchOrder.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    touchOrder.delete(oldest);
  }
}

/** Mark a toolkit entry as recently used (reads participate in the LRU). */
export function touchToolkitSessionKey(key: string, now = Date.now()): void {
  if (!isToolkitSessionKey(key)) return;
  noteTouched(key, now);
}

function embeddedAge(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const candidates = [record.time, record.timestamp, record.updatedAt, record.pausedAt];
  if (Array.isArray(record.traffic)) {
    for (const entry of record.traffic) {
      if (entry && typeof entry === 'object') candidates.push((entry as any).at);
    }
  }
  if (Array.isArray(record.queue)) {
    for (const entry of record.queue) {
      if (entry && typeof entry === 'object') candidates.push((entry as any).pausedAt);
    }
  }
  let newest: number | null = null;
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isFinite(value) && (newest === null || value > newest)) newest = value;
  }
  return newest;
}

interface EvictionCandidate {
  key: string;
  bytes: number;
  age: number;
  order: number;
}

function collectToolkitEntries(all: Record<string, unknown>): EvictionCandidate[] {
  const entries: EvictionCandidate[] = [];
  let order = 0;
  for (const [key, value] of Object.entries(all)) {
    order += 1;
    if (!isToolkitSessionKey(key)) continue;
    const bytes = estimateSessionEntryBytes(key, value);
    const touched = touchOrder.get(key);
    const age = touched ?? embeddedAge(value) ?? 0;
    entries.push({ key, bytes, age, order });
  }
  return entries;
}

/** Serialize budgeted writes so two callers cannot both fit under the cap. */
let writeChain: Promise<unknown> = Promise.resolve();

function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => undefined);
  return run;
}

/**
 * Write one toolkit session entry under the shared budget.
 *
 * - Refuses (without writing) when the entry exceeds the per-key cap.
 * - Evicts the least-recently-used toolkit entries, never `protectKeys` or the
 *   entry being written, until the toolkit total fits the global cap.
 * - Returns `ok: false` with a reason for every rejection/quota failure; never
 *   throws, so callers can record the error in their status/lastError.
 */
export function writeToolkitSessionEntry(
  key: string,
  value: unknown,
  options: SessionWriteOptions = {},
): Promise<SessionWriteResult> {
  return withWriteLock(async () => {
    const now = options.now ?? Date.now();
    const perKeyLimit = options.perKeyLimitBytes ?? SESSION_STORE_PER_KEY_LIMIT_BYTES;
    const globalLimit = options.globalLimitBytes ?? SESSION_STORE_GLOBAL_LIMIT_BYTES;
    const protectedKeys = new Set(options.protectKeys ?? []);
    protectedKeys.add(key);
    const bytes = estimateSessionEntryBytes(key, value);

    const fail = (
      reason: SessionStoreFailureReason,
      message: string,
      evicted: string[] = [],
    ): SessionWriteResult => {
      const failure: SessionStoreFailure = { key, bytes, reason, error: message, at: now };
      reportFailure(failure);
      return { ok: false, key, bytes, evicted, reason, error: message };
    };

    if (!Number.isFinite(bytes)) {
      return fail('per-key-limit', `会话存储条目 ${key} 无法序列化`);
    }
    if (bytes > perKeyLimit) {
      return fail(
        'per-key-limit',
        `会话存储条目 ${key} 超出单条上限（${bytes} > ${perKeyLimit} 字节）`,
      );
    }
    if (bytes > globalLimit) {
      return fail(
        'global-limit',
        `会话存储条目 ${key} 已超出全局预算（${bytes} > ${globalLimit} 字节）`,
      );
    }

    let all: Record<string, unknown>;
    try {
      all = (await chrome.storage.session.get(null)) ?? {};
    } catch (error: any) {
      return fail('storage', `读取会话存储失败：${String(error?.message || error)}`);
    }

    const evicted: string[] = [];
    const allToolkit = collectToolkitEntries(all);
    const candidates = allToolkit
      .filter((entry) => !protectedKeys.has(entry.key))
      // Oldest first; tie-break on storage enumeration order.
      .sort((left, right) => left.age - right.age || left.order - right.order);

    // Protected entries still occupy the shared bucket; only their eviction is
    // forbidden. The key being written replaces its own old value.
    let total = allToolkit.reduce((sum, entry) => {
      if (entry.key === key) return sum;
      return sum + (Number.isFinite(entry.bytes) ? entry.bytes : 0);
    }, 0);
    total += bytes;

    for (const candidate of candidates) {
      if (total <= globalLimit) break;
      if (!Number.isFinite(candidate.bytes)) {
        // An unserializable legacy entry cannot be measured; remove it so it
        // stops poisoning the budget.
        evicted.push(candidate.key);
        continue;
      }
      evicted.push(candidate.key);
      total -= candidate.bytes;
    }

    if (total > globalLimit) {
      // Protected keys alone exceed the budget. Do not delete anything: the
      // write cannot succeed anyway.
      return fail(
        'global-limit',
        `会话存储预算不足：写入 ${key} 需要 ${bytes} 字节，但可回收后仍有 ${total} 字节（上限 ${globalLimit} 字节）`,
      );
    }

    try {
      if (evicted.length) await chrome.storage.session.remove(evicted);
      await chrome.storage.session.set({ [key]: value });
    } catch (error: any) {
      const message = String(error?.message || error);
      const quota = /quota|QUOTA_BYTES|exceeded|capacity/i.test(message);
      if (!quota) {
        return fail('storage', `会话存储写入失败：${message}`, evicted);
      }
      // A real quota failure despite our estimate: drop every unprotected
      // toolkit entry and retry once. The written entry is protected.
      const remaining = ((await chrome.storage.session.get(null).catch(() => ({}))) ??
        {}) as Record<string, unknown>;
      const retryEvictions = collectToolkitEntries(remaining)
        .filter((entry) => !protectedKeys.has(entry.key))
        .map((entry) => entry.key);
      if (retryEvictions.length) {
        try {
          await chrome.storage.session.remove(retryEvictions);
          evicted.push(...retryEvictions);
          await chrome.storage.session.set({ [key]: value });
          noteTouched(key, now);
          return { ok: true, key, bytes, evicted };
        } catch (retryError: any) {
          return fail(
            'quota',
            `会话存储写入失败：${String(retryError?.message || retryError)}`,
            evicted,
          );
        }
      }
      return fail('quota', `会话存储写入失败：${message}`, evicted);
    }

    noteTouched(key, now);
    return { ok: true, key, bytes, evicted };
  });
}

/** Forget in-memory recency/diagnostics (used between tests and on resets). */
export function resetSessionStoreState(): void {
  touchOrder.clear();
  lastFailure = null;
}
