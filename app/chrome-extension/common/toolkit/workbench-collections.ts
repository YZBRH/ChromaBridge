/**
 * Workbench saved-request collections.
 *
 * Pure serialization / normalization helpers live here and have no chrome.*
 * dependency. The two storage helpers at the bottom are the only
 * chrome-specific code and are called from the side panel.
 */

import { translate, type UiLocale } from '@/common/i18n';
import { useUiLocale } from '@/entrypoints/shared/composables/useUiLocale';

function resolveLocale(locale?: UiLocale): UiLocale {
  return locale ?? useUiLocale().locale.value;
}

export const COLLECTIONS_KEY = 'cmp.workbench.collections.v1';
export const COLLECTIONS_FORMAT = 'cmp-workbench-collections';
export const COLLECTIONS_VERSION = 1;

export const MAX_COLLECTIONS = 50;
export const MAX_ITEMS_PER_COLLECTION = 200;
export const MAX_ITEM_HEADERS = 100;
export const MAX_ITEM_BODY_BYTES = 512 * 1024;
export const MAX_COLLECTION_TOTAL_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_ITEM_NAME_LENGTH = 200;
export const MAX_URL_LENGTH = 16 * 1024;
export const MAX_HEADER_VALUE_LENGTH = 64 * 1024;

export interface KeyValueRow {
  key: string;
  value: string;
}

export interface SavedRequest {
  id: string;
  name: string;
  method: string;
  url: string;
  params: KeyValueRow[];
  headers: KeyValueRow[];
  body: string;
  folder: string;
  tags: string[];
  followRedirects?: boolean;
  timeout?: number;
  createdAt: number;
  updatedAt: number;
}

export interface WorkbenchCollection {
  id: string;
  name: string;
  description: string;
  folders: string[];
  tags: string[];
  items: SavedRequest[];
  createdAt: number;
  updatedAt: number;
}

export interface CollectionExportDocument {
  format: typeof COLLECTIONS_FORMAT;
  version: typeof COLLECTIONS_VERSION;
  exportedAt: string;
  collections: WorkbenchCollection[];
}

export interface CollectionExportResult {
  document: CollectionExportDocument;
  warnings: string[];
}

export interface CollectionImportResult {
  collections: WorkbenchCollection[];
  warnings: string[];
}

export type CollectionErrorCode =
  | 'too-many-collections'
  | 'too-many-items'
  | 'too-large'
  | 'invalid-json'
  | 'invalid-format'
  | 'empty'
  | 'storage-error';

export class WorkbenchCollectionError extends Error {
  readonly code: CollectionErrorCode;

  constructor(code: CollectionErrorCode, message: string) {
    super(message);
    this.name = 'WorkbenchCollectionError';
    this.code = code;
  }
}

let idSeed = 0;
function makeId(prefix = 'col'): string {
  idSeed += 1;
  return `${prefix}-${Date.now().toString(36)}-${idSeed.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;
}

function clamp(value: unknown, maxLength: number): string {
  return String(value ?? '').slice(0, maxLength);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function uniqueStrings(values: unknown, max = 30): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const text = clamp(raw, 80).trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeRows(raw: unknown, maxRows: number, dedupe = true): KeyValueRow[] {
  if (!Array.isArray(raw)) return [];
  const out: KeyValueRow[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const key = clamp(record.key, MAX_HEADER_VALUE_LENGTH).trim();
    if (!key) continue;
    if (dedupe) {
      const dedupeKey = key.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
    }
    out.push({ key, value: clamp(record.value, MAX_HEADER_VALUE_LENGTH) });
    if (out.length >= maxRows) break;
  }
  return out;
}

export function makeSavedRequest(
  input: {
    name?: string;
    method?: string;
    url: string;
    params?: KeyValueRow[];
    headers?: KeyValueRow[];
    body?: string;
    folder?: string;
    tags?: string[];
    followRedirects?: boolean;
    timeout?: number;
  },
  now = Date.now(),
): SavedRequest {
  const method = clamp(input.method, 16).trim().toUpperCase() || 'GET';
  const url = clamp(input.url, MAX_URL_LENGTH).trim();
  const fallbackName = url ? `${method} ${url}` : method;
  return {
    id: makeId('req'),
    name:
      clamp(input.name, MAX_ITEM_NAME_LENGTH).trim() || clamp(fallbackName, MAX_ITEM_NAME_LENGTH),
    method,
    url,
    params: normalizeRows(input.params, MAX_ITEM_HEADERS, false),
    headers: normalizeRows(input.headers, MAX_ITEM_HEADERS),
    body: clamp(input.body, MAX_ITEM_BODY_BYTES),
    folder: clamp(input.folder, 120).trim(),
    tags: uniqueStrings(input.tags),
    followRedirects: input.followRedirects,
    timeout: Number.isFinite(input.timeout) ? Number(input.timeout) : undefined,
    createdAt: now,
    updatedAt: now,
  };
}

export function makeCollection(
  name?: string,
  now = Date.now(),
  locale?: UiLocale,
): WorkbenchCollection {
  const fallback = translate(resolveLocale(locale), 'toolkitWorkbench.collection.newDefault');
  return {
    id: makeId(),
    name: clamp(name, 120).trim() || fallback,
    description: '',
    folders: [],
    tags: [],
    items: [],
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeSavedRequest(raw: unknown, now = Date.now()): SavedRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const url = clamp(record.url, MAX_URL_LENGTH).trim();
  if (!url) return null;
  const method = clamp(record.method, 16).trim().toUpperCase() || 'GET';
  const createdAt = Number.isFinite(record.createdAt) ? Number(record.createdAt) : now;
  const updatedAt = Number.isFinite(record.updatedAt) ? Number(record.updatedAt) : createdAt;
  return {
    id: typeof record.id === 'string' && record.id ? record.id : makeId('req'),
    name:
      clamp(record.name, MAX_ITEM_NAME_LENGTH).trim() ||
      clamp(`${method} ${url}`, MAX_ITEM_NAME_LENGTH),
    method,
    url,
    params: normalizeRows(record.params, MAX_ITEM_HEADERS, false),
    headers: normalizeRows(record.headers, MAX_ITEM_HEADERS),
    body: clamp(record.body, MAX_ITEM_BODY_BYTES),
    folder: clamp(record.folder, 120).trim(),
    tags: uniqueStrings(record.tags),
    followRedirects: record.followRedirects !== false,
    timeout: Number.isFinite(record.timeout) ? Number(record.timeout) : 15,
    createdAt,
    updatedAt,
  };
}

function normalizeCollection(raw: unknown, now = Date.now()): WorkbenchCollection | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const name = clamp(record.name, 120).trim();
  if (!name) return null;
  const rawItems = Array.isArray(record.items) ? record.items : [];
  const items: SavedRequest[] = [];
  const ids = new Set<string>();
  for (const item of rawItems) {
    const request = normalizeSavedRequest(item, now);
    if (!request) continue;
    if (ids.has(request.id)) request.id = makeId('req');
    ids.add(request.id);
    items.push(request);
    if (items.length >= MAX_ITEMS_PER_COLLECTION) break;
  }
  const createdAt = Number.isFinite(record.createdAt) ? Number(record.createdAt) : now;
  const updatedAt = Number.isFinite(record.updatedAt) ? Number(record.updatedAt) : createdAt;
  return {
    id: typeof record.id === 'string' && record.id ? record.id : makeId(),
    name,
    description: clamp(record.description, 500),
    folders: uniqueStrings(record.folders),
    tags: uniqueStrings(record.tags),
    items,
    createdAt,
    updatedAt,
  };
}

/** Accept a bare array or an export document; drop malformed entries. */
export function normalizeCollections(raw: unknown, now = Date.now()): WorkbenchCollection[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.collections)) list = record.collections;
  }
  const out: WorkbenchCollection[] = [];
  const ids = new Set<string>();
  for (const item of list) {
    const collection = normalizeCollection(item, now);
    if (!collection) continue;
    if (ids.has(collection.id)) collection.id = makeId();
    ids.add(collection.id);
    out.push(collection);
    if (out.length >= MAX_COLLECTIONS) break;
  }
  return out;
}

/**
 * Build a versioned export document with raw values.
 */
export function exportCollections(
  collections: WorkbenchCollection[],
  options: { now?: number; locale?: UiLocale } = {},
): CollectionExportResult {
  const exported = collections.map((collection) => ({
    ...collection,
    folders: [...collection.folders],
    tags: [...collection.tags],
    items: collection.items.map((item) => ({ ...item })),
  }));
  return {
    document: {
      format: COLLECTIONS_FORMAT,
      version: COLLECTIONS_VERSION,
      exportedAt: new Date(options.now ?? Date.now()).toISOString(),
      collections: exported,
    },
    warnings: [
      translate(resolveLocale(options.locale), 'toolkitWorkbench.collection.exportRawWarning'),
    ],
  };
}

export function collectionsSerializedBytes(collections: WorkbenchCollection[]): number {
  return byteLength(JSON.stringify({ collections }));
}

/** Throw a coded error when collections exceed the storage/UX budget. */
export function assertCollectionsBudget(
  collections: WorkbenchCollection[],
  locale?: UiLocale,
): void {
  const resolved = resolveLocale(locale);
  if (collections.length > MAX_COLLECTIONS) {
    throw new WorkbenchCollectionError(
      'too-many-collections',
      translate(resolved, 'toolkitWorkbench.collection.tooManyCollections', {
        max: MAX_COLLECTIONS,
      }),
    );
  }
  for (const collection of collections) {
    if (collection.items.length > MAX_ITEMS_PER_COLLECTION) {
      throw new WorkbenchCollectionError(
        'too-many-items',
        translate(resolved, 'toolkitWorkbench.collection.tooManyItems', {
          name: collection.name,
          max: MAX_ITEMS_PER_COLLECTION,
        }),
      );
    }
    for (const item of collection.items) {
      if (byteLength(item.body) > MAX_ITEM_BODY_BYTES) {
        throw new WorkbenchCollectionError(
          'too-large',
          translate(resolved, 'toolkitWorkbench.collection.itemBodyTooLarge', {
            name: item.name,
            kb: Math.round(MAX_ITEM_BODY_BYTES / 1024),
          }),
        );
      }
    }
  }
  if (collectionsSerializedBytes(collections) > MAX_COLLECTION_TOTAL_BYTES) {
    throw new WorkbenchCollectionError(
      'too-large',
      translate(resolved, 'toolkitWorkbench.collection.totalTooLarge', {
        kb: Math.round(MAX_COLLECTION_TOTAL_BYTES / 1024),
      }),
    );
  }
}

/**
 * Parse an export document (or bare array) from text. Size and shape limits
 * are enforced with clear coded errors.
 */
export function parseCollectionsDocument(
  text: string,
  options: { maxBytes?: number; now?: number; locale?: UiLocale } = {},
): CollectionImportResult {
  const locale = resolveLocale(options.locale);
  const maxBytes = options.maxBytes ?? MAX_IMPORT_BYTES;
  const bytes = byteLength(text);
  if (bytes > maxBytes) {
    throw new WorkbenchCollectionError(
      'too-large',
      translate(locale, 'toolkitWorkbench.collection.importTooLarge', {
        kb: Math.round(maxBytes / 1024),
      }),
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WorkbenchCollectionError(
      'invalid-json',
      translate(locale, 'toolkitWorkbench.collection.invalidJson'),
    );
  }
  const document =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  if (document?.format && document.format !== COLLECTIONS_FORMAT) {
    throw new WorkbenchCollectionError(
      'invalid-format',
      translate(locale, 'toolkitWorkbench.collection.invalidFormat'),
    );
  }
  const rawCollections = Array.isArray(parsed) ? parsed : document?.collections;
  if (!Array.isArray(rawCollections)) {
    throw new WorkbenchCollectionError(
      'invalid-format',
      translate(locale, 'toolkitWorkbench.collection.missingCollections'),
    );
  }
  const warnings: string[] = [];
  if (rawCollections.length > MAX_COLLECTIONS) {
    warnings.push(
      translate(locale, 'toolkitWorkbench.collection.importManyCollectionsWarning', {
        max: MAX_COLLECTIONS,
      }),
    );
  }
  let oversizedBodies = 0;
  let oversizedCollections = 0;
  for (const rawCollection of rawCollections) {
    if (!rawCollection || typeof rawCollection !== 'object') continue;
    const items = (rawCollection as Record<string, unknown>).items;
    if (!Array.isArray(items)) continue;
    if (items.length > MAX_ITEMS_PER_COLLECTION) oversizedCollections += 1;
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const body = (rawItem as Record<string, unknown>).body;
      if (typeof body === 'string' && byteLength(body) > MAX_ITEM_BODY_BYTES) {
        oversizedBodies += 1;
      }
    }
  }
  if (oversizedCollections) {
    warnings.push(
      translate(locale, 'toolkitWorkbench.collection.importOversizedItemsWarning', {
        collections: oversizedCollections,
        max: MAX_ITEMS_PER_COLLECTION,
      }),
    );
  }
  if (oversizedBodies) {
    warnings.push(
      translate(locale, 'toolkitWorkbench.collection.importOversizedBodiesWarning', {
        count: oversizedBodies,
        kb: Math.round(MAX_ITEM_BODY_BYTES / 1024),
      }),
    );
  }
  const collections = normalizeCollections(rawCollections, options.now ?? Date.now());
  if (!collections.length) {
    throw new WorkbenchCollectionError(
      'empty',
      translate(locale, 'toolkitWorkbench.collection.noUsableCollections'),
    );
  }
  const importedItems = collections.reduce((sum, collection) => sum + collection.items.length, 0);
  warnings.push(
    translate(locale, 'toolkitWorkbench.collection.importSummary', {
      collections: collections.length,
      items: importedItems,
    }),
  );
  return {
    collections,
    warnings,
  };
}

function makeStorageError(err: unknown, locale?: UiLocale): WorkbenchCollectionError {
  const message = String((err as Error)?.message || err);
  const quota = /quota|QUOTA_BYTES|storage/i.test(message);
  const resolved = resolveLocale(locale);
  return new WorkbenchCollectionError(
    'storage-error',
    quota
      ? translate(resolved, 'toolkitWorkbench.collection.storageQuotaError')
      : translate(resolved, 'toolkitWorkbench.collection.storageSaveFailed', { error: message }),
  );
}

export type CollectionsLoadStatus = 'not-loaded' | 'loaded' | 'error';

export interface CollectionsLoadState {
  status: CollectionsLoadStatus;
  error: string | null;
  /** True while the in-memory list is known to be incomplete (load failed). */
  dirty: boolean;
}

let loadStatus: CollectionsLoadStatus = 'not-loaded';
let loadError: string | null = null;

/**
 * Whether the last load succeeded. A failed load returns an empty list so the
 * UI can still render, but saves are blocked until a retry succeeds (or the
 * caller explicitly requests a merge) so the persisted collections are not
 * silently overwritten by that empty list.
 */
export function getCollectionsLoadState(): CollectionsLoadState {
  return { status: loadStatus, error: loadError, dirty: loadStatus === 'error' };
}

async function readStoredCollections(): Promise<WorkbenchCollection[]> {
  const stored = await chrome.storage.local.get(COLLECTIONS_KEY);
  return normalizeCollections(stored?.[COLLECTIONS_KEY]);
}

export async function loadCollections(): Promise<WorkbenchCollection[]> {
  try {
    const collections = await readStoredCollections();
    loadStatus = 'loaded';
    loadError = null;
    return collections;
  } catch (err) {
    loadStatus = 'error';
    loadError = String((err as Error)?.message || err);
    return [];
  }
}

/** Merge by collection id; incoming collections win on collision. */
export function mergeCollections(
  stored: WorkbenchCollection[],
  incoming: WorkbenchCollection[],
): WorkbenchCollection[] {
  const merged = new Map<string, WorkbenchCollection>();
  for (const collection of stored) merged.set(collection.id, collection);
  for (const collection of incoming) merged.set(collection.id, collection);
  return Array.from(merged.values());
}

export interface SaveCollectionsOptions {
  /**
   * Explicitly merge with the persisted document before writing. This is the
   * only way to write after a failed load without retrying the load first.
   * Throws if the persisted document still cannot be read.
   */
  merge?: boolean;
  /** Optional locale override for thrown error messages. */
  locale?: UiLocale;
}

export async function saveCollections(
  collections: WorkbenchCollection[],
  options: SaveCollectionsOptions = {},
): Promise<void> {
  const locale = resolveLocale(options.locale);
  let next = collections;
  if (loadStatus === 'error') {
    if (options.merge !== true) {
      throw new WorkbenchCollectionError(
        'storage-error',
        loadError
          ? translate(locale, 'toolkitWorkbench.collection.saveBlockedWithDetail', {
              error: loadError,
            })
          : translate(locale, 'toolkitWorkbench.collection.saveBlocked'),
      );
    }
    try {
      next = mergeCollections(await readStoredCollections(), collections);
    } catch (err) {
      throw new WorkbenchCollectionError(
        'storage-error',
        translate(locale, 'toolkitWorkbench.collection.rereadFailed', {
          error: String((err as Error)?.message || err),
        }),
      );
    }
    loadStatus = 'loaded';
    loadError = null;
  }
  assertCollectionsBudget(next, options.locale);
  try {
    await chrome.storage.local.set({
      [COLLECTIONS_KEY]: {
        format: COLLECTIONS_FORMAT,
        version: COLLECTIONS_VERSION,
        collections: next,
      },
    });
    if (loadStatus === 'not-loaded') {
      loadStatus = 'loaded';
      loadError = null;
    }
  } catch (err) {
    throw makeStorageError(err, options.locale);
  }
}
