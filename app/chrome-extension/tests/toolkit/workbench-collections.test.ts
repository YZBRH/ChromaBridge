import { describe, expect, it } from 'vitest';
import {
  COLLECTIONS_KEY,
  MAX_COLLECTIONS,
  MAX_ITEMS_PER_COLLECTION,
  WorkbenchCollectionError,
  assertCollectionsBudget,
  exportCollections,
  getCollectionsLoadState,
  loadCollections,
  makeCollection,
  makeSavedRequest,
  normalizeCollections,
  parseCollectionsDocument,
  saveCollections,
} from '../../common/toolkit/workbench-collections';

function sampleItem(overrides: Partial<Parameters<typeof makeSavedRequest>[0]> = {}) {
  return makeSavedRequest({
    name: 'Login',
    method: 'post',
    url: 'https://api.example.com/login?token=query-secret&keep=1',
    headers: [
      { key: 'Authorization', value: 'Bearer super-secret' },
      { key: 'Cookie', value: 'sid=abc123' },
      { key: 'X-Api-Key', value: 'key-123' },
      { key: 'Content-Type', value: 'application/json' },
    ],
    params: [{ key: 'access_token', value: 'param-secret' }],
    body: JSON.stringify({ username: 'bob', password: 'hunter2', keep: 'ok' }),
    folder: 'auth',
    tags: ['smoke', 'prod'],
    timeout: 15,
    followRedirects: true,
    ...overrides,
  });
}

describe('saved request / collection creation', () => {
  it('fills a readable fallback name and uppercases the method', () => {
    const item = makeSavedRequest({ method: 'post', url: 'https://example.com/a' });
    expect(item.method).toBe('POST');
    expect(item.name).toBe('POST https://example.com/a');
    expect(item.tags).toEqual([]);
  });

  it('dedupes header names case-insensitively, keeping the first', () => {
    const item = makeSavedRequest({
      url: 'https://example.com',
      headers: [
        { key: 'Accept', value: 'a' },
        { key: 'accept', value: 'b' },
      ],
    });
    expect(item.headers).toEqual([{ key: 'Accept', value: 'a' }]);
  });

  it('preserves repeated query parameter keys', () => {
    const item = makeSavedRequest({
      url: 'https://example.com',
      params: [
        { key: 'tag', value: 'a' },
        { key: 'tag', value: 'b' },
      ],
    });
    expect(item.params).toEqual([
      { key: 'tag', value: 'a' },
      { key: 'tag', value: 'b' },
    ]);
  });

  it('normalizes stored shapes and caps items per collection', () => {
    const collection = makeCollection('Bulk');
    collection.items = Array.from({ length: MAX_ITEMS_PER_COLLECTION + 5 }, (_, index) =>
      sampleItem({ url: `https://example.com/${index}`, headers: [] }),
    );
    const normalized = normalizeCollections([collection, { name: '' }, null]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].items).toHaveLength(MAX_ITEMS_PER_COLLECTION);
  });

  it('drops entries without a URL and regenerates duplicate ids', () => {
    const normalized = normalizeCollections([
      {
        id: 'c1',
        name: 'A',
        items: [
          { id: 'same', url: 'https://a.example' },
          { id: 'same', url: 'https://b.example' },
          { id: 'bad', url: '' },
        ],
      },
      { id: 'c1', name: 'B', items: [] },
    ]);
    expect(normalized).toHaveLength(2);
    expect(normalized[0].items).toHaveLength(2);
    expect(normalized[0].items[0].id).not.toBe(normalized[0].items[1].id);
    expect(normalized[1].id).not.toBe(normalized[0].id);
  });
});

describe('collection export', () => {
  it('exports saved requests with raw headers, query params and bodies', () => {
    const collection = { ...makeCollection('Auth'), items: [sampleItem()] };
    const result = exportCollections([collection]);
    expect(result).not.toHaveProperty('redacted');
    const item = result.document.collections[0].items[0];

    const header = (name: string) => item.headers.find((row) => row.key === name)?.value;
    expect(header('Authorization')).toBe('Bearer super-secret');
    expect(header('Cookie')).toBe('sid=abc123');
    expect(header('X-Api-Key')).toBe('key-123');
    expect(header('Content-Type')).toBe('application/json');

    expect(item.url).toContain('token=query-secret');
    expect(item.url).toContain('keep=1');
    expect(item.params.find((row) => row.key === 'access_token')?.value).toBe('param-secret');

    const body = JSON.parse(item.body);
    expect(body.password).toBe('hunter2');
    expect(body.keep).toBe('ok');
    expect(body.username).toBe('bob');
    // The original collection must not be mutated by the export.
    expect(collection.items[0].headers[0].value).toBe('Bearer super-secret');
  });
});

describe('collection import / serialization', () => {
  it('round-trips an export document', () => {
    const collection = { ...makeCollection('Round trip'), items: [sampleItem()] };
    const text = JSON.stringify(exportCollections([collection]).document);
    const parsed = parseCollectionsDocument(text);
    expect(parsed.collections).toHaveLength(1);
    expect(parsed.collections[0].name).toBe('Round trip');
    expect(parsed.collections[0].items[0].name).toBe('Login');
  });

  it('rejects invalid JSON, wrong formats and empty documents', () => {
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (err) {
        return (err as WorkbenchCollectionError).code;
      }
      return '';
    };
    expect(code(() => parseCollectionsDocument('{not json'))).toBe('invalid-json');
    expect(code(() => parseCollectionsDocument('{"format":"other","collections":[]}'))).toBe(
      'invalid-format',
    );
    expect(code(() => parseCollectionsDocument('{"collections":[]}'))).toBe('empty');
    expect(code(() => parseCollectionsDocument('{"collections":[{"name":"x","items":[]}]}'))).toBe(
      '',
    );
  });

  it('rejects oversized documents before parsing', () => {
    expect(() => parseCollectionsDocument('{}', { maxBytes: 1 })).toThrowError(/导入文件超过/);
  });
});

describe('collection budget', () => {
  const errorCode = (fn: () => void): string => {
    try {
      fn();
    } catch (err) {
      return (err as WorkbenchCollectionError).code;
    }
    return '';
  };

  it('rejects too many collections', () => {
    const collections = Array.from({ length: MAX_COLLECTIONS + 1 }, (_, index) =>
      makeCollection(`C${index}`),
    );
    expect(errorCode(() => assertCollectionsBudget(collections))).toBe('too-many-collections');
  });

  it('rejects too many items in one collection', () => {
    const collection = makeCollection('Too many');
    collection.items = Array.from({ length: MAX_ITEMS_PER_COLLECTION + 1 }, (_, index) =>
      makeSavedRequest({ url: `https://example.com/${index}` }),
    );
    expect(errorCode(() => assertCollectionsBudget([collection]))).toBe('too-many-items');
  });

  it('maps storage quota failures to a clear coded error', async () => {
    const set = chrome.storage.local.set as unknown as {
      mockRejectedValueOnce: (error: Error) => void;
    };
    set.mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
    await expect(saveCollections([makeCollection('Quota')])).rejects.toMatchObject({
      code: 'storage-error',
      message: expect.stringContaining('配额'),
    });
  });
});

describe('collection load failure safety', () => {
  const get = chrome.storage.local.get as unknown as {
    mockRejectedValueOnce: (error: Error) => void;
    mockResolvedValueOnce: (value: unknown) => void;
  };
  const set = chrome.storage.local.set as unknown as {
    mock: { calls: Array<[Record<string, any>]> };
  };

  it('blocks overwrite saves after a failed load until a retry succeeds', async () => {
    get.mockRejectedValueOnce(new Error('storage read exploded'));
    await expect(loadCollections()).resolves.toEqual([]);
    expect(getCollectionsLoadState()).toMatchObject({
      status: 'error',
      error: expect.stringContaining('storage read exploded'),
      dirty: true,
    });

    // The empty list is not persisted over the existing document.
    await expect(saveCollections([makeCollection('New')])).rejects.toMatchObject({
      code: 'storage-error',
      message: expect.stringContaining('阻止覆盖写入'),
    });

    // A successful retry clears the guard.
    await loadCollections();
    expect(getCollectionsLoadState()).toMatchObject({
      status: 'loaded',
      error: null,
      dirty: false,
    });
    await expect(saveCollections([makeCollection('New')])).resolves.toBeUndefined();
  });

  it('merges with the persisted document when explicitly requested', async () => {
    const stored = { ...makeCollection('Stored'), id: 'stored-1' };
    const incoming = { ...makeCollection('Incoming'), id: 'incoming-1' };

    get.mockRejectedValueOnce(new Error('temporary read failure'));
    await loadCollections();
    expect(getCollectionsLoadState().status).toBe('error');

    get.mockResolvedValueOnce({
      [COLLECTIONS_KEY]: {
        format: 'cmp-workbench-collections',
        version: 1,
        collections: [stored],
      },
    });
    await expect(saveCollections([incoming], { merge: true })).resolves.toBeUndefined();

    const written = set.mock.calls[set.mock.calls.length - 1][0][COLLECTIONS_KEY].collections;
    expect(written.map((collection: { name: string }) => collection.name)).toEqual([
      'Stored',
      'Incoming',
    ]);
    expect(getCollectionsLoadState()).toMatchObject({ status: 'loaded', error: null });
  });
});
