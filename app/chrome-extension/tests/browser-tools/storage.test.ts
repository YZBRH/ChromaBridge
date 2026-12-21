// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  storageTool,
  STORAGE_EXPORT_FORMAT,
} from '../../entrypoints/background/tools/browser/storage';

let scriptResult: any;
let executeScript: ReturnType<typeof vi.fn>;
let tabs: { get: ReturnType<typeof vi.fn>; query: ReturnType<typeof vi.fn> };

function installChrome() {
  executeScript = vi.fn(async () => [{ result: scriptResult }]);
  tabs = {
    get: vi.fn(async (id: number) => {
      if (id !== 1) throw new Error(`No tab with id: ${id}`);
      return { id, url: 'https://example.com/app', active: true };
    }),
    query: vi.fn(async () => [{ id: 1, url: 'https://example.com/app', active: true }]),
  };
  (globalThis as any).chrome = {
    tabs,
    scripting: { executeScript },
  };
}

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  scriptResult = { ok: true, total: 0, entries: [] };
  installChrome();
});

describe('chrome_storage local/session', () => {
  it('lists raw previews by default', async () => {
    scriptResult = {
      ok: true,
      total: 2,
      entries: [
        { key: 'theme', value: 'dark', bytes: 4 },
        { key: 'authToken', value: 'super-secret', bytes: 12 },
      ],
    };

    const res = await storageTool.execute({ tabId: 1, scope: 'local' });

    const payload = body(res);
    expect(payload.success).toBe(true);
    expect(payload.count).toBe(2);
    expect(payload.entries[0]).toMatchObject({ key: 'theme', preview: 'dark' });
    expect(payload.entries[1]).toMatchObject({ key: 'authToken', preview: 'super-secret' });
    expect(payload.entries[0]).not.toHaveProperty('value');
    expect(payload).not.toHaveProperty('redacted');

    const injection = executeScript.mock.calls[0][0];
    expect(injection.target).toEqual({ tabId: 1 });
    expect(injection.world).toBe('ISOLATED');
    expect(injection.args[0]).toBe('local');
  });

  it('includeValues returns full values, capped per item', async () => {
    const huge = 'a'.repeat(70_000);
    scriptResult = {
      ok: true,
      total: 1,
      entries: [{ key: 'blob', value: huge, bytes: 70_000 }],
    };

    const res = await storageTool.execute({ tabId: 1, includeValues: true });
    const entry = body(res).entries[0];

    expect(entry.truncated).toBe(true);
    expect(new TextEncoder().encode(entry.value).length).toBeLessThanOrEqual(64 * 1024);
  });

  it('caps returned items at 200 and reports pagination', async () => {
    const entries = Array.from({ length: 250 }, (_, index) => ({
      key: `k${index}`,
      value: 'v',
      bytes: 1,
    }));
    scriptResult = { ok: true, total: 250, entries };

    const res = await storageTool.execute({ tabId: 1 });
    const payload = body(res);

    expect(payload.count).toBe(200);
    expect(payload.truncated).toBe(true);
    expect(payload.nextOffset).toBe(200);
  });

  it('get requires keys and reports missing keys', async () => {
    const noKeys = await storageTool.execute({ tabId: 1, action: 'get' });
    expect(noKeys.isError).toBe(true);
    expect((noKeys.content[0] as any).text).toMatch(/keys is required/);

    scriptResult = {
      ok: true,
      total: 2,
      entries: [{ key: 'a', value: '1', bytes: 1 }],
      missing: ['b'],
    };
    const res = await storageTool.execute({ tabId: 1, action: 'get', keys: ['a', 'b'] });
    const payload = body(res);
    expect(payload.missing).toEqual(['b']);
    expect(payload.entries[0]).toMatchObject({ key: 'a', value: '1' });
  });

  it('set writes entries and reports counts', async () => {
    scriptResult = { ok: true, updated: ['a', 'b'] };

    const res = await storageTool.execute({
      tabId: 1,
      action: 'set',
      entries: { a: '1', b: '2' },
    });
    const payload = body(res);
    expect(payload.count).toBe(2);
    expect(payload.keys).toEqual(['a', 'b']);
    const injection = executeScript.mock.calls[0][0];
    expect(injection.args[1]).toBe('set');
    expect(injection.args[5]).toEqual({ a: '1', b: '2' });
  });

  it('export document round-trips through import and keeps legacy shapes working', async () => {
    scriptResult = {
      ok: true,
      total: 1,
      entries: [{ key: 'theme', value: 'dark', bytes: 4 }],
    };
    const exported = body(await storageTool.execute({ tabId: 1, action: 'export' }));
    expect(exported.format).toBe(STORAGE_EXPORT_FORMAT);
    expect(exported.version).toBe(1);
    expect(exported.document.local).toEqual({ theme: 'dark' });

    scriptResult = { ok: true, updated: ['theme'] };
    const imported = body(
      await storageTool.execute({ tabId: 1, action: 'import', entries: exported.document }),
    );
    expect(imported.count).toBe(1);
    expect(executeScript.mock.calls.at(-1)![0].args[5]).toEqual({ theme: 'dark' });

    // The full export tool payload is also accepted directly.
    await storageTool.execute({ tabId: 1, action: 'import', entries: exported });
    expect(executeScript.mock.calls.at(-1)![0].args[5]).toEqual({ theme: 'dark' });

    // Plain key -> value map (backward compatible).
    await storageTool.execute({ tabId: 1, action: 'import', entries: { a: '1' } });
    expect(executeScript.mock.calls.at(-1)![0].args[5]).toEqual({ a: '1' });

    // Old export shape: [{ key, bytes, value }].
    await storageTool.execute({
      tabId: 1,
      action: 'import',
      entries: [{ key: 'b', bytes: 1, value: '2' }],
    });
    expect(executeScript.mock.calls.at(-1)![0].args[5]).toEqual({ b: '2' });
  });

  it('rejects oversized writes instead of truncating', async () => {
    const res = await storageTool.execute({
      tabId: 1,
      action: 'set',
      key: 'blob',
      value: 'a'.repeat(70_000),
    });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/exceeds/);
  });

  it('clear requires confirm:true', async () => {
    const denied = await storageTool.execute({ tabId: 1, action: 'clear' });
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as any).text).toMatch(/confirm:true/);

    scriptResult = { ok: true, removedCount: 3 };
    const res = await storageTool.execute({ tabId: 1, action: 'clear', confirm: true });
    expect(body(res).removed).toBe(3);
  });

  it('rejects an unknown scope', async () => {
    const res = await storageTool.execute({ tabId: 1, scope: 'bogus' as any });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/scope must be one of/);
  });

  it('rejects a missing tab and non-http pages', async () => {
    const missing = await storageTool.execute({ tabId: 999 });
    expect(missing.isError).toBe(true);
    expect((missing.content[0] as any).text).toMatch(/999/);

    tabs.get.mockResolvedValueOnce({ id: 1, url: 'chrome://settings', active: true });
    const opaque = await storageTool.execute({ tabId: 1 });
    expect(opaque.isError).toBe(true);
    expect((opaque.content[0] as any).text).toMatch(/http\(s\)/);
  });
});

describe('chrome_storage indexeddb', () => {
  it('lists databases, stores and records', async () => {
    scriptResult = { ok: true, databases: [{ name: 'app', version: 2 }] };
    const dbs = body(await storageTool.execute({ tabId: 1, scope: 'indexeddb' }));
    expect(dbs.databases).toEqual([{ name: 'app', version: 2 }]);
    expect(executeScript.mock.calls[0][0].args[0]).toBe('databases');

    scriptResult = { ok: true, database: 'app', version: 2, stores: [{ store: 'kv', count: 2 }] };
    const stores = body(
      await storageTool.execute({ tabId: 1, scope: 'indexeddb', database: 'app' }),
    );
    expect(stores.stores).toEqual([{ store: 'kv', count: 2 }]);

    scriptResult = {
      ok: true,
      database: 'app',
      store: 'kv',
      total: 1,
      records: [{ key: 'k1', value: '{"token":"abc"}', bytes: 15 }],
    };
    const records = body(
      await storageTool.execute({
        tabId: 1,
        scope: 'indexeddb',
        database: 'app',
        store: 'kv',
      }),
    );
    expect(records.records[0].key).toBe('k1');
    expect(records.records[0].value).toEqual({ token: 'abc' });
  });

  it('get reads exact IndexedDB records by key and keys', async () => {
    scriptResult = {
      ok: true,
      database: 'app',
      store: 'kv',
      total: 2,
      records: [{ key: 'k1', value: '{"a":1}', bytes: 7 }],
      missing: ['k2'],
    };
    const res = await storageTool.execute({
      tabId: 1,
      scope: 'indexeddb',
      action: 'get',
      database: 'app',
      store: 'kv',
      keys: ['k1', 'k2'],
    });
    const payload = body(res);
    expect(payload.records).toEqual([{ key: 'k1', value: { a: 1 }, bytes: 7 }]);
    expect(payload.missing).toEqual(['k2']);
    expect(payload.nextOffset).toBeNull();
    const injection = executeScript.mock.calls.at(-1)![0];
    expect(injection.args[0]).toBe('get');
    expect(injection.args[6]).toEqual(['k1', 'k2']);

    scriptResult = {
      ok: true,
      database: 'app',
      store: 'kv',
      total: 1,
      records: [{ key: 7, value: '7', bytes: 1 }],
    };
    const single = body(
      await storageTool.execute({
        tabId: 1,
        scope: 'indexeddb',
        action: 'get',
        database: 'app',
        store: 'kv',
        key: 7,
      }),
    );
    expect(single.records[0].key).toBe(7);
    expect(executeScript.mock.calls.at(-1)![0].args[6]).toEqual([7]);
  });

  it('get requires key or keys for indexeddb', async () => {
    const res = await storageTool.execute({
      tabId: 1,
      scope: 'indexeddb',
      action: 'get',
      database: 'app',
      store: 'kv',
    });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/requires key or keys/);
  });

  it('exports a versioned document and imports it back into IndexedDB', async () => {
    scriptResult = {
      ok: true,
      database: 'app',
      store: 'kv',
      total: 1,
      records: [{ key: 'k1', value: '{"a":1}', bytes: 7 }],
    };
    const exported = body(
      await storageTool.execute({
        tabId: 1,
        scope: 'indexeddb',
        action: 'export',
        database: 'app',
        store: 'kv',
      }),
    );
    expect(exported.format).toBe(STORAGE_EXPORT_FORMAT);
    expect(exported.version).toBe(1);
    expect(exported.document.indexeddb).toEqual([
      { database: 'app', store: 'kv', entries: [{ key: 'k1', value: { a: 1 } }] },
    ]);

    scriptResult = { ok: true, written: 1 };
    const imported = body(
      await storageTool.execute({
        tabId: 1,
        scope: 'indexeddb',
        action: 'import',
        entries: exported.document,
      }),
    );
    expect(imported.count).toBe(1);
    expect(imported.stores).toEqual(['app/kv']);
    const injection = executeScript.mock.calls.at(-1)![0];
    expect(injection.args[0]).toBe('write');
    expect(injection.args[1]).toBe('app');
    expect(injection.args[2]).toBe('kv');
    expect(injection.args[7]).toEqual([{ key: 'k1', value: { a: 1 } }]);
  });

  it('delete requires database, store, key and confirm:true', async () => {
    const missing = await storageTool.execute({
      tabId: 1,
      scope: 'indexeddb',
      action: 'remove',
      database: 'app',
      store: 'kv',
      key: 'k1',
    });
    expect(missing.isError).toBe(true);
    expect((missing.content[0] as any).text).toMatch(/confirm:true/);

    scriptResult = { ok: true, existed: true };
    const res = await storageTool.execute({
      tabId: 1,
      scope: 'indexeddb',
      action: 'remove',
      database: 'app',
      store: 'kv',
      key: 'k1',
      confirm: true,
    });
    expect(body(res).deleted).toBe(true);
    expect(executeScript.mock.calls.at(-1)![0].args[0]).toBe('delete');
  });

  it('rejects unsupported write actions for indexeddb', async () => {
    for (const action of ['set', 'clear'] as const) {
      const res = await storageTool.execute({ tabId: 1, scope: 'indexeddb', action });
      expect(res.isError).toBe(true);
      expect((res.content[0] as any).text).toMatch(/not supported for scope=indexeddb/);
    }
  });

  it('rejects an indexeddb import without a payload', async () => {
    const res = await storageTool.execute({
      tabId: 1,
      scope: 'indexeddb',
      action: 'import',
    });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/requires entries/);
  });
});
