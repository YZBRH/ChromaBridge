import { createErrorResponse, ToolResult } from '@/common/tool-handler';
import { BaseBrowserToolExecutor } from '../base-browser';
import { TOOL_NAMES } from 'chromabridge-shared';

/**
 * Structured web-storage inspector.
 *
 * Runs a fixed set of structured operations through
 * `chrome.scripting.executeScript`; there is deliberately no free-form code
 * path. Values are capped in the background so the page script stays simple
 * and testable.
 */

type StorageScope = 'local' | 'session' | 'indexeddb';
type StorageAction = 'list' | 'get' | 'set' | 'remove' | 'clear' | 'export' | 'import';

interface StorageParams {
  action?: StorageAction;
  scope?: StorageScope;
  tabId?: number;
  frameId?: number;
  keys?: string[];
  key?: string | number;
  value?: string;
  /**
   * Import payload. Accepts a plain key->value map (legacy), an
   * `[{key, value}]` array (legacy export shape) or a versioned storage
   * document produced by action=export.
   */
  entries?: unknown;
  database?: string;
  store?: string;
  limit?: number;
  offset?: number;
  includeValues?: boolean;
  confirm?: boolean;
}

/** Raw entry returned by the injected reader. */
interface PageEntry {
  key: string;
  value: string;
  bytes: number;
  valueTruncated?: boolean;
}

interface PageReadResult {
  ok: boolean;
  error?: string;
  total?: number;
  entries?: PageEntry[];
  missing?: Array<string | number>;
  records?: Array<{ key: string | number; value: string; bytes: number; truncated?: boolean }>;
  databases?: Array<{ name: string; version: number }>;
  stores?: Array<{ store: string; count?: number }>;
  database?: string;
  version?: number;
}

interface PageMutateResult {
  ok: boolean;
  error?: string;
  updated?: string[];
  removed?: string[];
  removedCount?: number;
  existed?: boolean;
  written?: number;
}

const ACTIONS: StorageAction[] = ['list', 'get', 'set', 'remove', 'clear', 'export', 'import'];
const SCOPES: StorageScope[] = ['local', 'session', 'indexeddb'];

const MAX_VALUE_BYTES = 64 * 1024;
const MAX_ITEMS = 200;
const MAX_TOTAL_BYTES = 256 * 1024;
const DEFAULT_LIMIT = 100;
const PREVIEW_BYTES = 160;

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function truncateToBytes(value: string, max: number): { text: string; truncated: boolean } {
  if (utf8Bytes(value) <= max) return { text: value, truncated: false };
  let text = value.slice(0, max);
  while (text.length > 0 && utf8Bytes(text) > max) {
    text = text.slice(0, Math.max(0, text.length - 16));
  }
  return { text, truncated: true };
}

/* ------------------------------------------------------------------ *
 * Export/import document format.
 *
 * A versioned envelope keeps local/session maps and IndexedDB entry
 * lists round-trippable. Import still accepts the legacy plain map and
 * the old export shape (`[{key, bytes, value}]`) so existing exports keep
 * working.
 * ------------------------------------------------------------------ */

export const STORAGE_EXPORT_FORMAT = 'chrome-mcp-storage';
export const STORAGE_EXPORT_VERSION = 1;
/** Hard cap for an imported storage document (1 MB). */
export const MAX_STORAGE_IMPORT_BYTES = 1024 * 1024;

export interface StorageExportDocument {
  format: typeof STORAGE_EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  local?: Record<string, string>;
  session?: Record<string, string>;
  indexeddb?: Array<{
    database: string;
    store: string;
    entries: Array<{ key: string | number; value: unknown }>;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function versionedDocument(value: unknown): StorageExportDocument | null {
  if (!isRecord(value)) return null;
  // Accept both the bare document and the full preview/export tool payload.
  const candidate = isRecord(value.document) ? value.document : value;
  if (candidate.format !== STORAGE_EXPORT_FORMAT) return null;
  if (Number(candidate.version) !== STORAGE_EXPORT_VERSION) return null;
  return candidate as unknown as StorageExportDocument;
}

function buildExportDocument(section: 'local' | 'session' | 'indexeddb', payload: unknown) {
  const document: StorageExportDocument = {
    format: STORAGE_EXPORT_FORMAT,
    version: STORAGE_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
  };
  (document as unknown as Record<string, unknown>)[section] = payload;
  return document;
}

function importPayloadBytes(value: unknown): number {
  return utf8Bytes(safeStringify(value));
}

function normalizeWebImportMap(
  value: unknown,
  scope: 'local' | 'session',
): { entries?: Record<string, string>; error?: string } {
  const document = versionedDocument(value);
  const source = document ? document[scope] : value;
  if (document && !isRecord(source)) {
    return { error: `storage document has no "${scope}" map to import` };
  }
  if (Array.isArray(source)) {
    const entries: Record<string, string> = {};
    for (const item of source) {
      if (!isRecord(item)) return { error: 'entries array items must be objects' };
      const key = item.key;
      if (typeof key !== 'string' && typeof key !== 'number') {
        return { error: 'entries array items must include a string or number key' };
      }
      if (typeof item.value !== 'string') {
        return { error: `Value for "${key}" must be a string` };
      }
      entries[String(key)] = item.value;
    }
    return { entries };
  }
  if (isRecord(source)) {
    const entries: Record<string, string> = {};
    for (const [key, item] of Object.entries(source)) {
      if (typeof item !== 'string') {
        return { error: `Value for "${key}" must be a string` };
      }
      entries[key] = item;
    }
    return { entries };
  }
  return { error: 'import requires a plain map, an entries array or a versioned document' };
}

function validateWebImportMap(entries: Record<string, string>): string | null {
  const keys = Object.keys(entries);
  if (keys.length > MAX_ITEMS) {
    return `Too many entries: ${keys.length} > ${MAX_ITEMS}`;
  }
  let total = 0;
  for (const key of keys) {
    const bytes = utf8Bytes(entries[key]);
    if (bytes > MAX_VALUE_BYTES) {
      return `Value for "${key}" exceeds ${MAX_VALUE_BYTES} bytes; not written`;
    }
    total += bytes;
  }
  if (total > MAX_STORAGE_IMPORT_BYTES) {
    return `Import payload exceeds ${MAX_STORAGE_IMPORT_BYTES} bytes; not written`;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * Injected page readers / writers (self-contained: serialized by Chrome).
 * ------------------------------------------------------------------ */

function pageStorageRead(scope: string, keys: string[] | null, limit: number, offset: number) {
  const storage = scope === 'session' ? window.sessionStorage : window.localStorage;
  const MAX_CHARS = 64 * 1024;
  const allKeys: string[] = [];
  if (keys && keys.length > 0) {
    for (const key of keys) allKeys.push(String(key));
  } else {
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key !== null) allKeys.push(key);
    }
  }
  const slice = allKeys.slice(offset, offset + limit);
  const entries: PageEntry[] = [];
  const missing: string[] = [];
  const encoder = new TextEncoder();
  for (const key of slice) {
    const raw = storage.getItem(key);
    if (raw === null) {
      if (keys) missing.push(key);
      continue;
    }
    let value = raw;
    let valueTruncated = false;
    if (value.length > MAX_CHARS) {
      value = value.slice(0, MAX_CHARS);
      valueTruncated = true;
    }
    entries.push({
      key,
      value,
      bytes: encoder.encode(raw).length,
      ...(valueTruncated ? { valueTruncated } : {}),
    });
  }
  return { ok: true, total: allKeys.length, entries, missing };
}

function pageStorageMutate(
  scope: string,
  action: string,
  keys: string[] | null,
  key: string | number | null,
  value: string | null,
  entries: Record<string, string> | null,
) {
  const storage = scope === 'session' ? window.sessionStorage : window.localStorage;
  if (action === 'set') {
    const updated: string[] = [];
    if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries)) {
        storage.setItem(String(k), String(v));
        updated.push(String(k));
      }
    } else if (key !== null && key !== undefined) {
      storage.setItem(String(key), value === null || value === undefined ? '' : String(value));
      updated.push(String(key));
    }
    return { ok: true, updated };
  }
  if (action === 'remove') {
    const list = (
      keys && keys.length > 0 ? keys : key !== null && key !== undefined ? [key] : []
    ).map(String);
    for (const k of list) storage.removeItem(k);
    return { ok: true, removed: list };
  }
  if (action === 'clear') {
    const removedCount = storage.length;
    storage.clear();
    return { ok: true, removedCount };
  }
  return { ok: false, error: `unsupported storage action: ${action}` };
}

async function pageIdbOp(
  op: string,
  database: string | null,
  store: string | null,
  key: string | number | null,
  limit: number,
  offset: number,
  keys?: Array<string | number> | null,
  entries?: Array<{ key: string | number; value: unknown }> | null,
) {
  const MAX_CHARS = 64 * 1024;
  const encoder = new TextEncoder();

  const listDatabases = async () => {
    const factory = indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ name?: string; version?: number }>>;
    };
    if (typeof factory.databases !== 'function') {
      return { ok: false, error: 'indexedDB.databases() is unavailable in this browser' };
    }
    const dbs = await factory.databases();
    return {
      ok: true,
      databases: dbs.map((db) => ({ name: db.name ?? '', version: db.version ?? 0 })),
    };
  };

  const databaseExists = async (name: string): Promise<boolean> => {
    try {
      const factory = indexedDB as IDBFactory & {
        databases?: () => Promise<Array<{ name?: string }>>;
      };
      if (typeof factory.databases !== 'function') return true;
      const dbs = await factory.databases();
      return dbs.some((db) => db.name === name);
    } catch {
      return true;
    }
  };

  const openDb = (name: string) =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error || new Error('Failed to open IndexedDB database'));
      request.onblocked = () => reject(new Error('IndexedDB open blocked by another connection'));
    });

  const requestToPromise = <T>(request: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
    });

  const transactionDone = (tx: IDBTransaction) =>
    new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });

  const serialize = (value: unknown) => {
    let text: string;
    try {
      const json = JSON.stringify(value);
      text = typeof json === 'string' ? json : String(value);
    } catch {
      text = String(value);
    }
    let truncated = false;
    if (text.length > MAX_CHARS) {
      text = text.slice(0, MAX_CHARS);
      truncated = true;
    }
    return { text, truncated, bytes: encoder.encode(text).length };
  };

  if (op === 'databases') return listDatabases();
  if (!database) return { ok: false, error: 'database is required' };
  if (op === 'stores' || op === 'read' || op === 'get' || op === 'write' || op === 'delete') {
    if (!(await databaseExists(database))) {
      return { ok: false, error: `IndexedDB database not found: ${database}` };
    }
  } else {
    return { ok: false, error: `unsupported IndexedDB operation: ${op}` };
  }

  const db = await openDb(database);
  try {
    if (op === 'stores') {
      const stores: Array<{ store: string; count?: number }> = [];
      for (const name of Array.from(db.objectStoreNames)) {
        try {
          const tx = db.transaction(name, 'readonly');
          const count = await requestToPromise(tx.objectStore(name).count());
          stores.push({ store: name, count });
        } catch {
          stores.push({ store: name });
        }
      }
      return { ok: true, database: db.name, version: db.version, stores };
    }

    if (!store) return { ok: false, error: 'store is required' };
    if (!db.objectStoreNames.contains(store)) {
      return { ok: false, error: `Object store not found: ${store}` };
    }

    if (op === 'read') {
      const countTx = db.transaction(store, 'readonly');
      const total = await requestToPromise(countTx.objectStore(store).count());
      const records = await new Promise<
        Array<{ key: string | number; value: string; bytes: number; truncated?: boolean }>
      >((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const storeObj = tx.objectStore(store);
        const request = storeObj.openCursor();
        const out: Array<{
          key: string | number;
          value: string;
          bytes: number;
          truncated?: boolean;
        }> = [];
        let skipped = 0;
        request.onerror = () => reject(request.error || new Error('IndexedDB cursor failed'));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve(out);
            return;
          }
          if (skipped < offset) {
            skipped += 1;
            cursor.continue();
            return;
          }
          if (out.length >= limit) {
            try {
              tx.abort();
            } catch {
              // Best effort; the transaction is dropped either way.
            }
            resolve(out);
            return;
          }
          const serialized = serialize(cursor.value);
          out.push({
            key: cursor.key as string | number,
            value: serialized.text,
            bytes: serialized.bytes,
            ...(serialized.truncated ? { truncated: true } : {}),
          });
          cursor.continue();
        };
      });
      return { ok: true, database: db.name, store, total, records };
    }

    if (op === 'get') {
      const requested = (keys || []).filter(
        (item): item is string | number =>
          typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)),
      );
      if (requested.length === 0) return { ok: false, error: 'keys is required' };
      const tx = db.transaction(store, 'readonly');
      const storeObj = tx.objectStore(store);
      // Create every request synchronously so the transaction stays active.
      const requests = requested.map((item) => storeObj.get(item as IDBValidKey));
      const values = await Promise.all(requests.map((request) => requestToPromise(request)));
      const records: Array<{
        key: string | number;
        value: string;
        bytes: number;
        truncated?: boolean;
      }> = [];
      const missing: Array<string | number> = [];
      requested.forEach((item, index) => {
        const value = values[index];
        if (value === undefined) {
          missing.push(item);
          return;
        }
        const serialized = serialize(value);
        records.push({
          key: item,
          value: serialized.text,
          bytes: serialized.bytes,
          ...(serialized.truncated ? { truncated: true } : {}),
        });
      });
      return {
        ok: true,
        database: db.name,
        store,
        total: requested.length,
        records,
        missing,
      };
    }

    if (op === 'write') {
      const list = Array.isArray(entries) ? entries : [];
      if (list.length === 0) return { ok: false, error: 'entries is required' };
      const tx = db.transaction(store, 'readwrite');
      const storeObj = tx.objectStore(store);
      for (const item of list) {
        storeObj.put(item.value, item.key as IDBValidKey);
      }
      await transactionDone(tx);
      return { ok: true, database: db.name, store, written: list.length };
    }

    // op === 'delete'
    if (key === null || key === undefined) return { ok: false, error: 'key is required' };
    const readTx = db.transaction(store, 'readonly');
    const existing = await requestToPromise(readTx.objectStore(store).get(key as IDBValidKey));
    const writeTx = db.transaction(store, 'readwrite');
    writeTx.objectStore(store).delete(key as IDBValidKey);
    await transactionDone(writeTx);
    return { ok: true, database: db.name, store, key, existed: existing !== undefined };
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------ *
 * Background projection helpers.
 * ------------------------------------------------------------------ */

interface ProjectedEntry {
  key: string;
  bytes: number;
  preview?: string;
  value?: string;
  truncated?: boolean;
  previewTruncated?: boolean;
}

function projectLocalEntries(
  entries: PageEntry[],
  options: { includeValues: boolean },
): { items: ProjectedEntry[]; truncated: boolean } {
  const items: ProjectedEntry[] = [];
  let used = 0;
  let truncated = false;
  for (const entry of entries) {
    if (items.length >= MAX_ITEMS) {
      truncated = true;
      break;
    }
    if (items.length > 0 && used + entry.bytes > MAX_TOTAL_BYTES) {
      truncated = true;
      break;
    }
    used += entry.bytes;
    const value = entry.value;
    if (options.includeValues) {
      const capped = truncateToBytes(value, MAX_VALUE_BYTES);
      items.push({
        key: entry.key,
        bytes: entry.bytes,
        value: capped.text,
        ...(capped.truncated || entry.valueTruncated ? { truncated: true } : {}),
      });
    } else {
      const capped = truncateToBytes(value, PREVIEW_BYTES);
      items.push({
        key: entry.key,
        bytes: entry.bytes,
        preview: capped.text,
        ...(capped.truncated || entry.valueTruncated ? { previewTruncated: true } : {}),
      });
    }
  }
  return { items, truncated };
}

function projectIdbRecords(records: NonNullable<PageReadResult['records']>): {
  items: Array<{ key: string | number; value: unknown; bytes: number; truncated?: boolean }>;
  truncated: boolean;
} {
  const items: Array<{
    key: string | number;
    value: unknown;
    bytes: number;
    truncated?: boolean;
  }> = [];
  let used = 0;
  let truncated = false;
  for (const record of records) {
    if (items.length >= MAX_ITEMS) {
      truncated = true;
      break;
    }
    if (items.length > 0 && used + record.bytes > MAX_TOTAL_BYTES) {
      truncated = true;
      break;
    }
    used += record.bytes;
    let value: unknown = record.value;
    let parseFailed = false;
    try {
      value = JSON.parse(record.value);
    } catch {
      parseFailed = true;
    }
    let serialized: string;
    if (parseFailed && typeof value === 'string') {
      serialized = value;
    } else {
      try {
        serialized = JSON.stringify(value);
      } catch {
        serialized = String(value);
      }
    }
    const capped = truncateToBytes(serialized, MAX_VALUE_BYTES);
    items.push({
      key: record.key,
      value: capped.truncated ? capped.text : value,
      bytes: record.bytes,
      ...(capped.truncated || record.truncated ? { truncated: true } : {}),
    });
  }
  return { items, truncated };
}

class StorageTool extends BaseBrowserToolExecutor {
  name = TOOL_NAMES.BROWSER.STORAGE;

  private async runInTab<T>(
    tabId: number,
    frameId: number | undefined,
    func: (...args: any[]) => any,
    args: unknown[],
  ): Promise<T> {
    const target: chrome.scripting.InjectionTarget = { tabId };
    if (typeof frameId === 'number') target.frameIds = [frameId];
    let results: chrome.scripting.InjectionResult<unknown>[];
    try {
      results = await chrome.scripting.executeScript({
        target,
        world: 'ISOLATED',
        func,
        args,
      } as chrome.scripting.ScriptInjection<unknown[], unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Cannot access storage in tab ${tabId}: ${message}. ` +
          'The tab may be a chrome:// page, an extension page or a cross-origin frame.',
      );
    }
    const result = results?.[0]?.result as T | undefined;
    if (!result || typeof result !== 'object') {
      throw new Error('Storage script returned no result');
    }
    return result;
  }

  private pageError(page: { ok: boolean; error?: string }): ToolResult | null {
    if (page.ok) return null;
    return createErrorResponse(page.error || 'Storage operation failed');
  }

  private success(payload: Record<string, unknown>): ToolResult {
    return {
      content: [{ type: 'text', text: JSON.stringify({ success: true, ...payload }) }],
      isError: false,
    };
  }

  async execute(args: StorageParams): Promise<ToolResult> {
    const params = args || {};
    const action = (params.action || 'list') as StorageAction;
    const scope = (params.scope || 'local') as StorageScope;

    if (!ACTIONS.includes(action)) {
      return createErrorResponse(`action must be one of: ${ACTIONS.join(', ')}`);
    }
    if (!SCOPES.includes(scope)) {
      return createErrorResponse(`scope must be one of: ${SCOPES.join(', ')}`);
    }

    let tabId: number;
    try {
      const explicit = await this.tryGetTab(params.tabId);
      const tab = explicit || (await this.getActiveTabOrThrowInWindow());
      if (!tab?.id) return createErrorResponse('Target tab has no ID');
      tabId = tab.id;
      const url = tab.url || '';
      if (!/^https?:/i.test(url)) {
        return createErrorResponse(
          `Storage requires an http(s) tab (current URL: ${url || 'unknown'}).`,
        );
      }
    } catch (error) {
      return createErrorResponse(error instanceof Error ? error.message : String(error));
    }

    const frameId = typeof params.frameId === 'number' ? params.frameId : undefined;
    const limit = clampInt(params.limit, DEFAULT_LIMIT, 1, MAX_ITEMS);
    const offset = clampInt(params.offset, 0, 0, Number.MAX_SAFE_INTEGER);

    try {
      if (scope === 'indexeddb') {
        return await this.executeIndexedDb(params, action, tabId, frameId, limit, offset);
      }
      return await this.executeWebStorage(params, action, scope, tabId, frameId, limit, offset);
    } catch (error) {
      return createErrorResponse(
        `Storage ${action} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async executeWebStorage(
    params: StorageParams,
    action: StorageAction,
    scope: StorageScope,
    tabId: number,
    frameId: number | undefined,
    limit: number,
    offset: number,
  ): Promise<ToolResult> {
    if (action === 'list' || action === 'get' || action === 'export') {
      const requestedKeys =
        action === 'get'
          ? Array.isArray(params.keys) && params.keys.length > 0
            ? params.keys.slice(0, MAX_ITEMS).map(String)
            : null
          : null;
      if (action === 'get' && !requestedKeys) {
        return createErrorResponse('keys is required for action=get');
      }
      const page = await this.runInTab<PageReadResult>(tabId, frameId, pageStorageRead, [
        scope,
        requestedKeys,
        action === 'list' ? limit : MAX_ITEMS,
        action === 'list' ? offset : 0,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;

      const pageEntries = page.entries || [];
      const includeValues = action !== 'list' || params.includeValues === true;
      const projected = projectLocalEntries(pageEntries, { includeValues });
      const total = page.total ?? pageEntries.length;
      const moreItems =
        action === 'get'
          ? pageEntries.length + (page.missing?.length ?? 0) < (requestedKeys?.length ?? 0)
          : offset + pageEntries.length < total;
      const keysTruncated =
        action === 'get' && Array.isArray(params.keys) && params.keys.length > MAX_ITEMS;
      const truncated = projected.truncated || moreItems || keysTruncated;
      const nextOffset =
        action === 'get' ? null : truncated ? offset + projected.items.length : null;

      const payload: Record<string, unknown> = {
        action,
        scope,
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        count: projected.items.length,
        total,
        offset,
        limit,
        truncated,
        nextOffset,
        entries: projected.items,
        ...(page.missing && page.missing.length > 0 ? { missing: page.missing } : {}),
      };
      if (action === 'export') {
        const map: Record<string, string> = {};
        for (const item of projected.items) {
          if (typeof item.value === 'string') map[item.key] = item.value;
        }
        payload.format = STORAGE_EXPORT_FORMAT;
        payload.version = STORAGE_EXPORT_VERSION;
        payload.document = buildExportDocument(scope === 'session' ? 'session' : 'local', map);
      }
      return this.success(payload);
    }

    if (action === 'set' || action === 'import') {
      let record: Record<string, string>;
      if (action === 'import' && params.entries !== undefined) {
        if (importPayloadBytes(params.entries) > MAX_STORAGE_IMPORT_BYTES) {
          return createErrorResponse(
            `Import payload exceeds ${MAX_STORAGE_IMPORT_BYTES} bytes; not written`,
          );
        }
        const normalized = normalizeWebImportMap(
          params.entries,
          scope === 'session' ? 'session' : 'local',
        );
        if (normalized.error) return createErrorResponse(normalized.error);
        record = normalized.entries ?? {};
      } else {
        const entries = isRecord(params.entries) ? params.entries : null;
        const hasSingleKey = params.key !== undefined && params.key !== null;
        if (!entries && !hasSingleKey) {
          return createErrorResponse('set/import requires entries or key+value');
        }
        const rawRecord = entries || { [String(params.key)]: params.value ?? '' };
        const built: Record<string, string> = {};
        for (const [key, item] of Object.entries(rawRecord)) {
          if (typeof item !== 'string') {
            return createErrorResponse(`Value for "${key}" must be a string`);
          }
          built[key] = item;
        }
        record = built;
      }
      const recordKeys = Object.keys(record);
      const validationError = validateWebImportMap(record);
      if (validationError) return createErrorResponse(validationError);
      const page = await this.runInTab<PageMutateResult>(tabId, frameId, pageStorageMutate, [
        scope,
        'set',
        null,
        null,
        null,
        record,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      return this.success({
        action,
        scope,
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        count: page.updated?.length ?? recordKeys.length,
        keys: page.updated ?? recordKeys,
      });
    }

    if (action === 'remove') {
      const requested = Array.isArray(params.keys)
        ? params.keys
        : params.key !== undefined && params.key !== null
          ? [String(params.key)]
          : [];
      const keys = requested.map(String).filter(Boolean);
      if (keys.length === 0) return createErrorResponse('keys is required for action=remove');
      if (keys.length > MAX_ITEMS) {
        return createErrorResponse(`Too many keys: ${keys.length} > ${MAX_ITEMS}`);
      }
      const page = await this.runInTab<PageMutateResult>(tabId, frameId, pageStorageMutate, [
        scope,
        'remove',
        keys,
        null,
        null,
        null,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      return this.success({
        action,
        scope,
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        count: page.removed?.length ?? keys.length,
        keys: page.removed ?? keys,
      });
    }

    // clear
    if (params.confirm !== true) {
      return createErrorResponse(
        'clear is destructive: pass confirm:true to remove every key in this scope',
      );
    }
    const page = await this.runInTab<PageMutateResult>(tabId, frameId, pageStorageMutate, [
      scope,
      'clear',
      null,
      null,
      null,
      null,
    ]);
    const failure = this.pageError(page);
    if (failure) return failure;
    return this.success({
      action,
      scope,
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      removed: page.removedCount ?? 0,
    });
  }

  private async executeIndexedDb(
    params: StorageParams,
    action: StorageAction,
    tabId: number,
    frameId: number | undefined,
    limit: number,
    offset: number,
  ): Promise<ToolResult> {
    if (action === 'set' || action === 'clear') {
      return createErrorResponse(
        `action=${action} is not supported for scope=indexeddb; supported: list, get, remove, export, import`,
      );
    }

    if (action === 'import') {
      return this.importIndexedDb(params, tabId, frameId);
    }

    if (action === 'remove') {
      if (!params.database || !params.store) {
        return createErrorResponse('indexeddb remove requires database and store');
      }
      if (params.key === undefined || params.key === null) {
        return createErrorResponse('indexeddb remove requires key');
      }
      if (params.confirm !== true) {
        return createErrorResponse('indexeddb remove is destructive: pass confirm:true');
      }
      const page = await this.runInTab<PageMutateResult>(tabId, frameId, pageIdbOp, [
        'delete',
        params.database,
        params.store,
        params.key,
        limit,
        offset,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      return this.success({
        action,
        scope: 'indexeddb',
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        database: params.database,
        store: params.store,
        key: params.key,
        deleted: page.existed === true,
      });
    }

    // list / get / export
    if (!params.database) {
      if (action !== 'list') {
        return createErrorResponse(`indexeddb ${action} requires database`);
      }
      const page = await this.runInTab<PageReadResult>(tabId, frameId, pageIdbOp, [
        'databases',
        null,
        null,
        null,
        limit,
        offset,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      return this.success({
        action,
        scope: 'indexeddb',
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        count: page.databases?.length ?? 0,
        databases: page.databases ?? [],
      });
    }

    if (!params.store) {
      if (action !== 'list') {
        return createErrorResponse(`indexeddb ${action} requires store`);
      }
      const page = await this.runInTab<PageReadResult>(tabId, frameId, pageIdbOp, [
        'stores',
        params.database,
        null,
        null,
        limit,
        offset,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      return this.success({
        action,
        scope: 'indexeddb',
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        database: page.database ?? params.database,
        version: page.version,
        count: page.stores?.length ?? 0,
        stores: page.stores ?? [],
      });
    }

    if (action === 'get') {
      const requested: Array<string | number> = [];
      if (Array.isArray(params.keys) && params.keys.length > 0) {
        for (const item of params.keys.slice(0, MAX_ITEMS)) requested.push(String(item));
      } else if (params.key !== undefined && params.key !== null) {
        requested.push(typeof params.key === 'number' ? params.key : String(params.key));
      }
      if (requested.length === 0) {
        return createErrorResponse('indexeddb get requires key or keys');
      }
      const keysTruncated = Array.isArray(params.keys) && params.keys.length > MAX_ITEMS;
      const page = await this.runInTab<PageReadResult>(tabId, frameId, pageIdbOp, [
        'get',
        params.database,
        params.store,
        null,
        requested.length,
        0,
        requested,
        null,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      const projected = projectIdbRecords(page.records || []);
      return this.success({
        action,
        scope: 'indexeddb',
        tabId,
        ...(frameId !== undefined ? { frameId } : {}),
        database: page.database ?? params.database,
        store: params.store,
        count: projected.items.length,
        total: requested.length,
        truncated: projected.truncated || keysTruncated,
        nextOffset: null,
        records: projected.items,
        ...(page.missing && page.missing.length > 0 ? { missing: page.missing } : {}),
      });
    }

    const readLimit = action === 'export' ? MAX_ITEMS : limit;
    const readOffset = action === 'export' ? 0 : offset;
    const page = await this.runInTab<PageReadResult>(tabId, frameId, pageIdbOp, [
      'read',
      params.database,
      params.store,
      null,
      readLimit,
      readOffset,
      null,
      null,
    ]);
    const failure = this.pageError(page);
    if (failure) return failure;

    const projected = projectIdbRecords(page.records || []);
    const total = page.total ?? page.records?.length ?? 0;
    const moreItems = readOffset + (page.records?.length ?? 0) < total;
    const truncated = projected.truncated || moreItems;
    const payload: Record<string, unknown> = {
      action,
      scope: 'indexeddb',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      database: page.database ?? params.database,
      store: params.store,
      count: projected.items.length,
      total,
      offset: readOffset,
      limit: readLimit,
      truncated,
      nextOffset: moreItems ? readOffset + projected.items.length : null,
      records: projected.items,
    };
    if (action === 'export') {
      const entries = projected.items.map((item) => ({ key: item.key, value: item.value }));
      payload.format = STORAGE_EXPORT_FORMAT;
      payload.version = STORAGE_EXPORT_VERSION;
      payload.document = buildExportDocument('indexeddb', [
        {
          database: page.database ?? params.database,
          store: params.store,
          entries,
        },
      ]);
    }
    return this.success(payload);
  }

  private async importIndexedDb(
    params: StorageParams,
    tabId: number,
    frameId: number | undefined,
  ): Promise<ToolResult> {
    const payload = params.entries;
    if (payload === undefined || payload === null) {
      return createErrorResponse(
        'indexeddb import requires entries (versioned document, {key,value} array or plain map)',
      );
    }
    if (importPayloadBytes(payload) > MAX_STORAGE_IMPORT_BYTES) {
      return createErrorResponse(
        `Import payload exceeds ${MAX_STORAGE_IMPORT_BYTES} bytes; not written`,
      );
    }

    let rawGroups: unknown[];
    const document = versionedDocument(payload);
    if (document) {
      rawGroups = Array.isArray(document.indexeddb) ? document.indexeddb : [];
      if (rawGroups.length === 0) {
        return createErrorResponse('storage document has no indexeddb entries to import');
      }
    } else if (Array.isArray(payload)) {
      if (!params.database || !params.store) {
        return createErrorResponse(
          'indexeddb import requires database and store with an entry array',
        );
      }
      rawGroups = [{ database: params.database, store: params.store, entries: payload }];
    } else if (isRecord(payload)) {
      if (!params.database || !params.store) {
        return createErrorResponse('indexeddb import requires database and store with a plain map');
      }
      rawGroups = [
        {
          database: params.database,
          store: params.store,
          entries: Object.entries(payload).map(([key, value]) => ({ key, value })),
        },
      ];
    } else {
      return createErrorResponse(
        'indexeddb import requires a versioned document, an entries array or a plain map',
      );
    }

    const normalized: Array<{
      database: string;
      store: string;
      entries: Array<{ key: string | number; value: unknown }>;
    }> = [];
    let totalEntries = 0;
    for (const rawGroup of rawGroups) {
      const group = isRecord(rawGroup) ? rawGroup : null;
      if (!group) return createErrorResponse('indexeddb import groups must be objects');
      const database = typeof group.database === 'string' ? group.database : '';
      const store = typeof group.store === 'string' ? group.store : '';
      if (!database || !store) {
        return createErrorResponse('Each indexeddb import group needs database and store');
      }
      if (params.database && database !== params.database) continue;
      if (params.store && store !== params.store) continue;
      if (!Array.isArray(group.entries)) {
        return createErrorResponse(`IndexedDB group ${database}/${store} needs an entries array`);
      }
      if (group.entries.length > MAX_ITEMS) {
        return createErrorResponse(
          `IndexedDB group ${database}/${store} has too many entries: ` +
            `${group.entries.length} > ${MAX_ITEMS}`,
        );
      }
      const entries: Array<{ key: string | number; value: unknown }> = [];
      for (const item of group.entries) {
        if (!isRecord(item)) {
          return createErrorResponse(`IndexedDB group ${database}/${store} has a non-object entry`);
        }
        const key = item.key;
        if (typeof key !== 'string' && !(typeof key === 'number' && Number.isFinite(key))) {
          return createErrorResponse(
            `IndexedDB group ${database}/${store} entries need a string or number key`,
          );
        }
        if (importPayloadBytes(item.value) > MAX_VALUE_BYTES) {
          return createErrorResponse(
            `Value for IndexedDB key "${key}" exceeds ${MAX_VALUE_BYTES} bytes; not written`,
          );
        }
        entries.push({ key, value: item.value });
      }
      totalEntries += entries.length;
      if (totalEntries > MAX_ITEMS) {
        return createErrorResponse(
          `Too many IndexedDB entries to import: ${totalEntries} > ${MAX_ITEMS}`,
        );
      }
      normalized.push({ database, store, entries });
    }

    if (normalized.length === 0) {
      return createErrorResponse('No matching IndexedDB database/store to import into');
    }

    let written = 0;
    for (const group of normalized) {
      const page = await this.runInTab<PageMutateResult>(tabId, frameId, pageIdbOp, [
        'write',
        group.database,
        group.store,
        null,
        0,
        0,
        null,
        group.entries,
      ]);
      const failure = this.pageError(page);
      if (failure) return failure;
      written += page.written ?? group.entries.length;
    }
    return this.success({
      action: 'import',
      scope: 'indexeddb',
      tabId,
      ...(frameId !== undefined ? { frameId } : {}),
      count: written,
      entries: totalEntries,
      databases: Array.from(new Set(normalized.map((group) => group.database))),
      stores: normalized.map((group) => `${group.database}/${group.store}`),
    });
  }
}

export const storageTool = new StorageTool();
