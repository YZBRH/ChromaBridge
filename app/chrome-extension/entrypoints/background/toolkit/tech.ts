import {
  hostMatchesTarget,
  normalizeToolkitHost,
  toolkitHostOf,
  type TechDetection,
  type TechSnapshot,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import type { TechDb, TechDef } from '@/common/toolkit/tech-matcher';
import { writeToolkitSessionEntry, touchToolkitSessionKey } from './session-store';

const TECH_SCRIPT_FILE = 'content-scripts/toolkit-tech.js';
const SNAPSHOT_PREFIX = 'tk-tech:';
const HEADERS_PREFIX = 'tk-tech-headers:';
const MAX_SNAPSHOT_DETECTIONS = 200;
const MAX_HEADER_BYTES = 128 * 1024;
const PROBE_TIMEOUT_MS = 5000;

/** Response headers can legitimately repeat (e.g. set-cookie); keep both. */
export type TechHeaderMap = Record<string, string | string[]>;

/** Snapshots are keyed by tab + document so a reload cannot leak old results. */
export interface TechSnapshotRecord extends TechSnapshot {
  documentId?: string;
}

interface ProbePath {
  /** Original database key: returned as-is so the matcher can look it up. */
  original: string;
  /** Trimmed, leading-dot/window-prefix-normalised path used for traversal. */
  parts: string[];
}

const UNSAFE_JS_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

// Snapshot/header maps are keyed by `${tabId}` or `${tabId}:${documentId}`.
const tabHeaders = new Map<string, TechHeaderMap>();
const tabDocuments = new Map<number, string>();

let headerCaptureEnabled = true;
let headerEvents = 0;
let lastHeaderUrl = '';
let lastHeaderType = '';
let lastHeaderTabId = -999;
let lastHeaderStatus = 0;
let lastHeaderError = '';
let lastSnapshotError = '';

let techDbPromise: Promise<TechDb | null> | null = null;
let techDbRulesWarmed = false;

function documentKey(tabId: number, documentId?: string): string {
  return documentId ? `${tabId}:${documentId}` : String(tabId);
}

function snapshotStorageKey(tabId: number, documentId?: string): string {
  return `${SNAPSHOT_PREFIX}${documentKey(tabId, documentId)}`;
}

function headersStorageKey(tabId: number, documentId?: string): string {
  return `${HEADERS_PREFIX}${documentKey(tabId, documentId)}`;
}

/** Record the document id the tab currently shows (from webRequest/webNavigation). */
export function noteTabDocument(tabId: number, documentId?: string): void {
  if (!documentId) return;
  tabDocuments.set(tabId, documentId);
}

export function getTabDocument(tabId: number): string | undefined {
  return tabDocuments.get(tabId);
}

async function resolveDocumentId(tabId: number): Promise<string | undefined> {
  const known = tabDocuments.get(tabId);
  if (known) return known;
  try {
    const frame = await chrome.webNavigation?.getFrame?.({ tabId, frameId: 0 });
    const documentId = (frame as { documentId?: string } | null | undefined)?.documentId;
    if (documentId) {
      tabDocuments.set(tabId, documentId);
      return documentId;
    }
  } catch {
    // webNavigation is unavailable in some test/embedding contexts.
  }
  return undefined;
}

async function sessionKeyList(): Promise<string[]> {
  try {
    const all = await chrome.storage.session.get(null);
    return Object.keys(all ?? {});
  } catch {
    return [];
  }
}

/**
 * Remove every session key for a tab, optionally keeping one document.
 * When `keepDocumentId` is supplied the base (`${tabId}`) entry is kept too:
 * it may hold headers captured without a documentId that have not been
 * promoted yet, and the caller decides whether it is superseded.
 */
async function removeSessionKeysForTab(
  tabId: number,
  prefix: string,
  keepDocumentId?: string,
): Promise<void> {
  const base = `${prefix}${tabId}`;
  const keys = await sessionKeyList();
  const remove: string[] = [];
  for (const key of keys) {
    if (key === base) {
      if (!keepDocumentId) remove.push(key);
      continue;
    }
    if (!key.startsWith(`${base}:`)) continue;
    const documentId = key.slice(base.length + 1);
    if (!keepDocumentId || documentId !== keepDocumentId) remove.push(key);
  }
  if (remove.length) await chrome.storage.session.remove(remove).catch(() => undefined);
}

async function clearHeaderSessionKeys(): Promise<void> {
  const keys = await sessionKeyList();
  const remove = keys.filter((key) => key.startsWith(HEADERS_PREFIX));
  if (remove.length) await chrome.storage.session.remove(remove).catch(() => undefined);
}

/**
 * Synchronous listener registration is required for MV3 service-worker wakes.
 * Capture is enabled optimistically so the request that wakes the worker is
 * not lost while settings are still loading asynchronously; applyAll() later
 * disables it (and clears stored headers) when the user turns tech detection
 * off.
 */
export function installTechHeaderCapture(): void {
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      headerEvents += 1;
      lastHeaderUrl = details.url;
      lastHeaderType = details.type;
      lastHeaderTabId = details.tabId;
      lastHeaderStatus = details.statusCode;
      try {
        if (!headerCaptureEnabled || details.tabId < 0 || details.type !== 'main_frame') {
          return undefined;
        }
        const documentId = (details as { documentId?: string }).documentId;
        const key = headersStorageKey(details.tabId, documentId);
        if (documentId) {
          tabDocuments.set(details.tabId, documentId);
          // A document-scoped capture is authoritative and supersedes any
          // earlier base capture for the tab.
          const baseKey = headersStorageKey(details.tabId);
          if (tabHeaders.delete(baseKey)) {
            void chrome.storage.session.remove(baseKey).catch(() => undefined);
          }
        }
        // Chrome 150 omits details.documentId on main-frame webRequest events.
        // In that case the newest response is kept under the base tab key and
        // promoted to the committed document by pruneTechForTab().
        const headers: TechHeaderMap = {};
        for (const header of details.responseHeaders || []) {
          if (!header.name) continue;
          // Keep empty values: some fingerprints only need the header to exist.
          const name = header.name.toLowerCase();
          const value = String(header.value ?? '');
          const existing = headers[name];
          if (existing === undefined) headers[name] = value;
          else if (Array.isArray(existing)) existing.push(value);
          else headers[name] = [existing, value];
        }
        // Bound what a single page can pin in session storage.
        if (JSON.stringify(headers).length > MAX_HEADER_BYTES) return undefined;
        tabHeaders.set(key, headers);
        void writeToolkitSessionEntry(key, headers, { protectKeys: [key] })
          .then((result) => {
            if (!result.ok) lastHeaderError = String(result.error || '会话存储写入失败');
            else lastHeaderError = '';
          })
          .catch((error) => {
            lastHeaderError = String(error?.message || error);
          });
      } catch (error: any) {
        lastHeaderError = String(error?.message || error);
      }
      return undefined;
    },
    { urls: ['<all_urls>'], types: ['main_frame'] },
    ['responseHeaders', 'extraHeaders'],
  );
}

export function setHeaderCapture(enabled: boolean): void {
  headerCaptureEnabled = enabled;
  if (!enabled) {
    tabHeaders.clear();
    void clearHeaderSessionKeys();
  }
}

export function headerCaptureDiagnostics(): {
  enabled: boolean;
  events: number;
  lastUrl: string;
  lastType: string;
  lastTabId: number;
  lastStatus: number;
  lastError: string;
  snapshotError: string;
  tabs: number[];
} {
  return {
    enabled: headerCaptureEnabled,
    events: headerEvents,
    lastUrl: lastHeaderUrl,
    lastType: lastHeaderType,
    lastTabId: lastHeaderTabId,
    lastStatus: lastHeaderStatus,
    lastError: lastHeaderError,
    snapshotError: lastSnapshotError,
    tabs: Array.from(
      new Set(
        Array.from(tabHeaders.keys()).map((key) => {
          const rest = key.startsWith(HEADERS_PREFIX) ? key.slice(HEADERS_PREFIX.length) : key;
          return Number.parseInt(rest.split(':')[0], 10);
        }),
      ),
    ).filter((tabId) => Number.isFinite(tabId)),
  };
}

/** Read a header entry from the in-memory cache, then session storage. */
async function readHeaderEntry(key: string): Promise<TechHeaderMap | undefined> {
  const memory = tabHeaders.get(key);
  if (memory) return memory;
  try {
    const stored = await chrome.storage.session.get(key);
    const entry = (stored[key] as TechHeaderMap | undefined) ?? undefined;
    if (entry) touchToolkitSessionKey(key);
    return entry;
  } catch {
    return undefined;
  }
}

export async function getHeadersForTab(tabId: number, documentId?: string): Promise<TechHeaderMap> {
  // A content script from an older document must not read the new document's
  // headers (and vice versa).
  if (documentId) {
    const known = tabDocuments.get(tabId);
    if (known && known !== documentId) return {};
  }
  const doc = documentId ?? (await resolveDocumentId(tabId));
  // Prefer the document-scoped entry so per-document isolation holds. Fall
  // back to the base entry when the document is known but no document-scoped
  // capture exists: on Chrome 150 webRequest omits documentId, so the base
  // entry is the only evidence until (or unless) a commit promotes it.
  const candidates = doc
    ? [headersStorageKey(tabId, doc), headersStorageKey(tabId)]
    : [headersStorageKey(tabId)];
  for (const key of candidates) {
    const entry = await readHeaderEntry(key);
    if (entry) return entry;
  }
  return {};
}

export function isTechHostDisabled(settings: WebToolkitSettings, host: string): boolean {
  const normalized = normalizeToolkitHost(host);
  if (!normalized) return true;
  return settings.tech.disabledHosts.some((entry) => hostMatchesTarget(normalized, entry));
}

/**
 * Normalise a database JS path for traversal. Leading dots and a `window.`
 * prefix are stripped; arbitrary dot-separated segments are allowed (the page
 * probe uses bracket access). Only prototype-poisoning segments are rejected.
 */
export function normalizeJsProbePath(raw: string): string[] | null {
  let path = String(raw ?? '').trim();
  if (!path) return null;
  path = path.replace(/^\.+/, '').replace(/^window\./, '');
  const parts = path.split('.');
  if (!parts.length || parts.some((part) => !part || UNSAFE_JS_SEGMENTS.has(part))) return null;
  return parts;
}

/** Read the page's JS globals in MAIN world so the scanner can match them. */
export async function probeJsGlobals(
  tabId: number,
  paths: string[],
): Promise<Record<string, string>> {
  const seen = new Set<string>();
  const wanted: ProbePath[] = [];
  for (const raw of paths) {
    const original = String(raw ?? '');
    if (!original || seen.has(original)) continue;
    const parts = normalizeJsProbePath(original);
    if (!parts) continue;
    seen.add(original);
    wanted.push({ original, parts });
    if (wanted.length >= 20000) break;
  }
  if (!wanted.length) return {};

  const probe = async (list: ProbePath[]): Promise<Record<string, string>> => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: 'MAIN',
      func: (pathsToProbe: Array<{ original: string; parts: string[] }>) => {
        const unsafe = new Set(['__proto__', 'prototype', 'constructor']);
        const safeAccessorRoots = new Set([
          'window',
          'document',
          'navigator',
          'location',
          'performance',
          'localStorage',
          'sessionStorage',
          'screen',
          'history',
        ]);
        const normalise = (raw: string): string[] | null => {
          let path = String(raw ?? '').trim();
          if (!path) return null;
          path = path.replace(/^\.+/, '').replace(/^window\./, '');
          const parts = path.split('.');
          if (!parts.length || parts.some((part) => !part || unsafe.has(part))) return null;
          return parts;
        };
        const readProperty = (
          target: any,
          key: string,
          allowedAccessor: boolean,
        ): { ok: boolean; value?: any } => {
          let cursor = target;
          while (cursor !== null && cursor !== undefined) {
            try {
              const descriptor = Object.getOwnPropertyDescriptor(cursor, key);
              if (descriptor) {
                // Never invoke page-defined getters: they can block the main
                // thread indefinitely. Built-in roots we rely on are exempt.
                if ((descriptor.get || descriptor.set) && !allowedAccessor) {
                  return { ok: false };
                }
                return { ok: true, value: descriptor.get ? target[key] : descriptor.value };
              }
            } catch {
              return { ok: false };
            }
            cursor = Object.getPrototypeOf(cursor);
          }
          return { ok: false };
        };
        const out: Record<string, string> = {};
        for (const entry of pathsToProbe) {
          const parts = entry?.parts?.length ? entry.parts : normalise(entry?.original);
          if (!parts) continue;
          let current: any = window;
          let ok = true;
          for (let index = 0; index < parts.length; index += 1) {
            const part = parts[index];
            if (current === null || current === undefined) {
              ok = false;
              break;
            }
            const read = readProperty(current, part, index === 0 && safeAccessorRoots.has(part));
            if (!read.ok) {
              ok = false;
              break;
            }
            current = read.value;
          }
          if (!ok) continue;
          if (current === undefined) continue;
          const type = typeof current;
          if (type === 'string' || type === 'number' || type === 'boolean' || type === 'bigint') {
            out[entry.original] = String(current);
          } else if (type === 'function') {
            out[entry.original] = 'function';
          } else if (current === null) {
            out[entry.original] = 'null';
          } else {
            out[entry.original] = '[object]';
          }
        }
        return out;
      },
      args: [list],
    });
    return (result?.result as Record<string, string>) ?? {};
  };

  const values: Record<string, string> = {};
  // The database has thousands of JS paths; probing only the first batch made
  // libraries such as Webpack/GA/Ads invisible. Batch so one oversized
  // executeScript call cannot drop the whole probe.
  const BATCH_SIZE = 10000;
  const run = (async () => {
    for (let index = 0; index < wanted.length; index += BATCH_SIZE) {
      try {
        Object.assign(values, await probe(wanted.slice(index, index + BATCH_SIZE)));
      } catch {
        // Keep probing the remaining batches.
      }
    }
  })();
  // A hanging page getter or a stuck executeScript must not wedge the scan
  // scheduler; return whatever batches completed within the budget.
  await Promise.race([
    run.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => setTimeout(resolve, PROBE_TIMEOUT_MS)),
  ]);
  return values;
}

/**
 * Lazily load the dataset once per service-worker lifetime.
 *
 * Deliberately the full `db.json`: the background uses the descriptive fields
 * (description/website/icon) to enrich panel detections and includes/excludes
 * rules when merging snapshots. The page scanner loads the smaller generated
 * `db.scan.json` and falls back to this file.
 */
export function loadTechDb(): Promise<TechDb | null> {
  if (!techDbPromise) {
    techDbPromise = (async () => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return null;
        const response = await fetch(chrome.runtime.getURL('toolkit/tech/db.json'));
        if (!response.ok) return null;
        return (await response.json()) as TechDb;
      } catch {
        return null;
      }
    })();
  }
  return techDbPromise;
}

/** Warm the cached dataset without blocking the caller. */
export function warmTechDb(): void {
  if (techDbRulesWarmed) return;
  techDbRulesWarmed = true;
  void loadTechDb().catch(() => undefined);
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function sortDetections(detections: TechDetection[]): TechDetection[] {
  return [...detections].sort(
    (left, right) => right.confidence - left.confidence || left.name.localeCompare(right.name),
  );
}

/** Keep only fields the panel cannot derive from the dataset, plus enrichment. */
function compactDetections(detections: TechDetection[]): TechDetection[] {
  return detections.map((item) => ({
    name: item.name,
    confidence: item.confidence,
    version: item.version,
    categories: item.categories || [],
  }));
}

function enrichDetections(
  detections: TechDetection[],
  db: TechDb | null | undefined,
): TechDetection[] {
  if (!db) return detections;
  return detections.map((item) => {
    const def = db.technologies[item.name];
    if (!def) return item;
    return {
      ...item,
      description: item.description ?? def.description,
      website: item.website ?? def.website,
      icon: item.icon ?? def.icon,
    };
  });
}

/** Re-apply excludes/requires after unioning two scans. */
function applySnapshotInvariants(
  detections: TechDetection[],
  db: Pick<TechDb, 'technologies'> | null | undefined,
): TechDetection[] {
  if (!db) return detections;
  const byName = new Map(detections.map((item) => [item.name, item]));
  const defined = (name: string): TechDef | undefined => db.technologies[name];

  for (const [name, self] of Array.from(byName)) {
    const def = defined(name);
    const excludes = asArray(def?.excludes);
    if (!excludes.length) continue;
    for (const excluded of excludes) {
      if (excluded === name) continue;
      const other = byName.get(excluded);
      if (other && self.confidence >= other.confidence) byName.delete(excluded);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    const presentCategories = new Set<number>();
    for (const name of byName.keys()) {
      for (const category of defined(name)?.cats || []) presentCategories.add(category);
    }
    for (const name of Array.from(byName.keys())) {
      const def = defined(name);
      if (!def) continue;
      const requires = asArray(def.requires);
      if (requires.some((required) => !byName.has(required))) {
        byName.delete(name);
        changed = true;
        continue;
      }
      const requiresCategory = asArray(def.requiresCategory);
      if (requiresCategory.some((category) => !presentCategories.has(category))) {
        byName.delete(name);
        changed = true;
      }
    }
  }
  return Array.from(byName.values());
}

/**
 * Merge two scans of the same document. A later, narrower follow-up scan must
 * not erase an earlier hit, but scans from another URL/document must not leak
 * either. Newer confidence wins; a version is preserved when the newer scan
 * could not extract one.
 */
export function mergeTechSnapshots(
  previous: TechSnapshotRecord | null | undefined,
  next: TechSnapshotRecord,
  db?: Pick<TechDb, 'technologies'> | null,
): TechSnapshotRecord {
  const sameDocument =
    !!previous &&
    previous.url === next.url &&
    (!previous.documentId || !next.documentId || previous.documentId === next.documentId);
  if (!sameDocument) {
    return {
      ...next,
      detections: sortDetections(applySnapshotInvariants(next.detections, db)).slice(
        0,
        MAX_SNAPSHOT_DETECTIONS,
      ),
    };
  }
  const merged = new Map<string, TechDetection>();
  for (const item of previous!.detections) merged.set(item.name, { ...item });
  for (const item of next.detections) {
    const old = merged.get(item.name);
    if (!old || item.confidence >= old.confidence) {
      merged.set(item.name, {
        ...item,
        // Keep the old version when the new evidence has none.
        version: item.version || old?.version,
        description: item.description ?? old?.description,
        website: item.website ?? old?.website,
        icon: item.icon ?? old?.icon,
      });
    } else if (!old.version && item.version) {
      merged.set(item.name, { ...old, version: item.version });
    }
  }
  return {
    ...next,
    detections: sortDetections(applySnapshotInvariants(Array.from(merged.values()), db)).slice(
      0,
      MAX_SNAPSHOT_DETECTIONS,
    ),
  };
}

export async function saveTechSnapshot(snapshot: TechSnapshotRecord): Promise<void> {
  try {
    const documentId = snapshot.documentId ?? (await resolveDocumentId(snapshot.tabId));
    const record: TechSnapshotRecord = {
      ...snapshot,
      documentId,
      // The panel can re-hydrate description/website/icon from the dataset;
      // persisting them for every detection wastes session quota.
      detections: compactDetections(snapshot.detections),
    };
    const key = snapshotStorageKey(snapshot.tabId, documentId);
    const result = await writeToolkitSessionEntry(key, record, {
      // Per-document isolation: evicting a sibling document is fine, but never
      // touch the snapshot this write is replacing.
      protectKeys: [key],
    });
    if (!result.ok) {
      lastSnapshotError = String(result.error || '会话存储写入失败');
      console.warn('[Toolkit] tech snapshot storage budget:', lastSnapshotError);
    } else {
      lastSnapshotError = '';
    }
  } catch (error: any) {
    // Snapshot is transient; report quota failures instead of silently
    // dropping them.
    lastSnapshotError = String(error?.message || error);
    console.warn('[Toolkit] tech snapshot storage failed:', error);
  }
}

export async function getTechSnapshot(tabId: number): Promise<TechSnapshotRecord | null> {
  try {
    const documentId = await resolveDocumentId(tabId);
    // Do not fall back to the pre-documentId key when we know the document:
    // that entry may belong to a previous load of the same URL.
    const candidates = documentId
      ? [snapshotStorageKey(tabId, documentId)]
      : [snapshotStorageKey(tabId)];
    let snapshot: TechSnapshotRecord | null = null;
    for (const key of candidates) {
      const stored = await chrome.storage.session.get(key);
      snapshot = (stored[key] as TechSnapshotRecord) ?? null;
      if (snapshot) {
        touchToolkitSessionKey(key);
        break;
      }
    }
    if (!snapshot) return null;
    // A stale snapshot must not be reported for a different document.
    if (documentId && snapshot.documentId && snapshot.documentId !== documentId) return null;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url && snapshot.url && snapshot.url !== tab.url) return null;
    const db = await loadTechDb();
    return { ...snapshot, detections: enrichDetections(snapshot.detections, db) };
  } catch {
    return null;
  }
}

/** Drop every snapshot/header entry for a tab (tab closed or reset). */
export async function clearTechSnapshot(tabId: number): Promise<void> {
  tabDocuments.delete(tabId);
  for (const key of Array.from(tabHeaders.keys())) {
    if (key === headersStorageKey(tabId) || key.startsWith(`${headersStorageKey(tabId)}:`)) {
      tabHeaders.delete(key);
    }
  }
  await Promise.all([
    removeSessionKeysForTab(tabId, SNAPSHOT_PREFIX),
    removeSessionKeysForTab(tabId, HEADERS_PREFIX),
  ]);
}

/**
 * On a main-frame commit keep only the new document's entries. Headers for the
 * new document were captured at response time (before commit), so they must
 * survive this prune.
 *
 * On Chrome 150 webRequest does not expose `details.documentId` for
 * main-frame requests, so those headers were stored under the base tab key.
 * When the commit identifies the new document, promote that base entry to the
 * document-scoped key instead of deleting it. When no document can be
 * identified, leave the base entry untouched: it is the only evidence we have.
 */
export async function pruneTechForTab(tabId: number, documentId?: string): Promise<void> {
  let resolved = documentId;
  if (!resolved) {
    // Prefer the live frame identity over any earlier in-memory association.
    try {
      const frame = await chrome.webNavigation?.getFrame?.({ tabId, frameId: 0 });
      resolved = (frame as { documentId?: string } | null | undefined)?.documentId;
    } catch {
      // webNavigation is unavailable in some test/embedding contexts.
    }
  }
  if (!resolved) {
    // Cannot distinguish documents: do not destroy headers captured without a
    // documentId (the Chrome 150 path).
    return;
  }
  tabDocuments.set(tabId, resolved);

  const headersBase = headersStorageKey(tabId);
  const documentHeadersKey = headersStorageKey(tabId, resolved);
  const baseEntry = await readHeaderEntry(headersBase);
  const documentEntry = await readHeaderEntry(documentHeadersKey);

  if (baseEntry) {
    if (documentEntry) {
      // The newer document already has document-scoped headers; the base
      // capture is superseded and can be dropped.
      tabHeaders.delete(headersBase);
      await chrome.storage.session.remove(headersBase).catch(() => undefined);
    } else {
      // Headers captured without a documentId belong to the document that
      // just committed: promote rather than prune them.
      tabHeaders.set(documentHeadersKey, baseEntry);
      try {
        const promoted = await writeToolkitSessionEntry(documentHeadersKey, baseEntry, {
          // Keep the fallback copy until the new document-scoped entry is
          // safely written.
          protectKeys: [documentHeadersKey, headersBase],
        });
        if (!promoted.ok) throw new Error(promoted.error || '会话存储写入失败');
        tabHeaders.delete(headersBase);
        await chrome.storage.session.remove(headersBase).catch(() => undefined);
      } catch (error: any) {
        // Keep the base entry as the only copy if promotion failed.
        lastHeaderError = String(error?.message || error);
      }
    }
  }

  // Drop every other document's in-memory entries.
  for (const key of Array.from(tabHeaders.keys())) {
    if (!key.startsWith(`${headersBase}:`)) continue;
    if (key === documentHeadersKey) continue;
    tabHeaders.delete(key);
  }
  await Promise.all([
    removeSessionKeysForTab(tabId, SNAPSHOT_PREFIX, resolved),
    // The updated helper keeps the base entry; it was either promoted above or
    // is the only evidence when promotion was not possible.
    removeSessionKeysForTab(tabId, HEADERS_PREFIX, resolved),
  ]);
}

export async function scanTab(
  tabId: number,
  settings: WebToolkitSettings,
  force = false,
): Promise<{ started: boolean; reason?: string; via?: string }> {
  if (settings.core.pauseAll) {
    return { started: false, reason: '工具集已暂停' };
  }
  if (!settings.tech.enabled && !force) {
    return { started: false, reason: '技术识别已关闭' };
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const url = tab?.url ?? '';
  if (!/^https?:/i.test(url)) return { started: false, reason: '仅支持 http/https 页面' };
  const host = toolkitHostOf(url);
  if (!host) return { started: false, reason: '无法解析主机名' };
  if (isTechHostDisabled(settings, host) && !force) {
    return { started: false, reason: '该站点已被排除' };
  }
  const excluded = isTechHostDisabled(settings, host);
  const control = {
    type: 'tk_tech_control',
    enabled: settings.tech.enabled && !settings.core.pauseAll,
    paused: settings.core.pauseAll,
    excluded,
  };
  try {
    // Existing scanners need authoritative settings before a forced run, and
    // a runtime-registered scanner may have loaded after the last broadcast.
    // Sending this on every scan also makes the content-side probe gate
    // (`controlsKnown`) reliable. It is a no-op when no scanner is installed.
    await chrome.tabs.sendMessage(tabId, control, { frameId: 0 }).catch(() => undefined);
    // The scanner stays installed after its first injection; ask it to rescan.
    const reply = (await chrome.tabs.sendMessage(
      tabId,
      { type: 'tk_tech_scan_now', force },
      { frameId: 0 },
    )) as { scanner?: boolean } | undefined;
    if (reply?.scanner === true) return { started: true, via: 'message' };
  } catch {
    // Not installed yet: inject it for the first time.
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: [TECH_SCRIPT_FILE],
      injectImmediately: true,
    });
    // The freshly injected scanner defaults to "auto enabled". Tell it the
    // real state first (so a disabled/excluded host stops after this forced
    // run) and then start it with the correct force flag.
    await chrome.tabs.sendMessage(tabId, control, { frameId: 0 }).catch(() => undefined);
    await chrome.tabs
      .sendMessage(tabId, { type: 'tk_tech_scan_now', force }, { frameId: 0 })
      .catch(() => undefined);
    return { started: true, via: 'inject' };
  } catch (error: any) {
    return { started: false, reason: String(error?.message || error) };
  }
}

/** Called on tab load completion / activation / SPA navigation. */
export function scheduleScan(tabId: number, url: string, settings: WebToolkitSettings): void {
  if (settings.core.pauseAll || !settings.tech.enabled) return;
  if (!/^https?:/i.test(url)) return;
  if (isTechHostDisabled(settings, toolkitHostOf(url))) return;
  void scanTab(tabId, settings).catch(() => undefined);
}

/**
 * Tell installed scanners whether they should keep running. Content scripts
 * cannot receive chrome.runtime.sendMessage broadcasts, so target tabs.
 */
export async function broadcastTechControl(settings: WebToolkitSettings): Promise<void> {
  const enabled = settings.tech.enabled && !settings.core.pauseAll;
  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch {
    return;
  }
  await Promise.all(
    tabs.map(async (tab) => {
      const tabId = tab.id;
      const url = String(tab.url ?? '');
      if (typeof tabId !== 'number' || !/^https?:/i.test(url)) return;
      const excluded = isTechHostDisabled(settings, toolkitHostOf(url));
      await chrome.tabs
        .sendMessage(
          tabId,
          {
            type: 'tk_tech_control',
            enabled,
            paused: settings.core.pauseAll,
            excluded,
          },
          { frameId: 0 },
        )
        .catch(() => undefined);
    }),
  );
}

export async function techStatus(settings: WebToolkitSettings): Promise<{
  enabled: boolean;
  paused: boolean;
  headerCapture: boolean;
  disabledHosts: string[];
  detections: number;
  /** Non-empty when a snapshot/header write was rejected by the session budget. */
  storageError: string;
}> {
  return {
    enabled: settings.tech.enabled,
    paused: settings.core.pauseAll,
    headerCapture: headerCaptureEnabled,
    disabledHosts: settings.tech.disabledHosts,
    detections: 0,
    storageError: lastSnapshotError || lastHeaderError,
  };
}

export type { TechDetection };
