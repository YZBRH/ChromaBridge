import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  estimateSessionEntryBytes,
  getLastSessionStoreFailure,
  isToolkitSessionKey,
  resetSessionStoreState,
  SESSION_STORE_GLOBAL_LIMIT_BYTES,
  writeToolkitSessionEntry,
} from '@/entrypoints/background/toolkit/session-store';

interface SessionMock {
  data: Record<string, unknown>;
  /** When set, the next set() call rejects with this message. */
  failSetWith?: string;
  setCalls: number;
}

function installSessionMock(): SessionMock {
  const mock: SessionMock = { data: {}, setCalls: 0 };
  const session = {
    get: vi.fn(async (keys: unknown) => {
      if (typeof keys === 'string') {
        return keys in mock.data ? { [keys]: mock.data[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (typeof key === 'string' && key in mock.data) out[key] = mock.data[key];
        }
        return out;
      }
      return { ...mock.data };
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      mock.setCalls += 1;
      if (mock.failSetWith) {
        const message = mock.failSetWith;
        mock.failSetWith = undefined;
        throw new Error(message);
      }
      Object.assign(mock.data, items);
    }),
    remove: vi.fn(async (keys: unknown) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (typeof key === 'string') delete mock.data[key];
      }
    }),
  };
  vi.stubGlobal('chrome', { storage: { session } });
  return mock;
}

function payload(size: number) {
  return { data: 'x'.repeat(size) };
}

let mock: SessionMock;

beforeEach(() => {
  resetSessionStoreState();
  mock = installSessionMock();
});

afterEach(() => {
  resetSessionStoreState();
});

describe('session-store budget helper', () => {
  it('measures key + JSON bytes, including multi-byte characters', () => {
    const bytes = estimateSessionEntryBytes('tk-tech:1', { name: '测试' });
    expect(bytes).toBe(
      new TextEncoder().encode('tk-tech:1').byteLength +
        new TextEncoder().encode(JSON.stringify({ name: '测试' })).byteLength,
    );
    expect(isToolkitSessionKey('tk-tech-headers:1:2')).toBe(true);
    expect(isToolkitSessionKey('tk-tech:1')).toBe(true);
    expect(isToolkitSessionKey('cmp.pageRequest.1')).toBe(true);
    expect(isToolkitSessionKey('tk-intercept:1')).toBe(true);
    expect(isToolkitSessionKey('unrelated')).toBe(false);
    expect(SESSION_STORE_GLOBAL_LIMIT_BYTES).toBeLessThanOrEqual(8 * 1024 * 1024);
  });

  it('refuses an entry above the per-key cap without writing', async () => {
    const result = await writeToolkitSessionEntry('tk-tech:1', payload(1000), {
      perKeyLimitBytes: 100,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('per-key-limit');
    expect(mock.setCalls).toBe(0);
    expect(getLastSessionStoreFailure()).toMatchObject({
      key: 'tk-tech:1',
      reason: 'per-key-limit',
    });
  });

  it('evicts the least-recently-used toolkit entry when the global cap is reached', async () => {
    const limit = 2500;
    await writeToolkitSessionEntry('tk-tech:1', payload(1000), {
      globalLimitBytes: limit,
      now: 1_000,
    });
    await writeToolkitSessionEntry('cmp.pageRequest.2', payload(1000), {
      globalLimitBytes: limit,
      now: 2_000,
    });
    const third = await writeToolkitSessionEntry('tk-intercept:3', payload(1000), {
      globalLimitBytes: limit,
      now: 3_000,
    });

    expect(third.ok).toBe(true);
    expect(third.evicted).toContain('tk-tech:1');
    expect(mock.data['tk-tech:1']).toBeUndefined();
    expect(mock.data['cmp.pageRequest.2']).toBeDefined();
    expect(mock.data['tk-intercept:3']).toBeDefined();
  });

  it('honours protectKeys and never evicts entries outside toolkit prefixes', async () => {
    mock.data['unrelated-key'] = payload(50);
    const limit = 2500;
    await writeToolkitSessionEntry('tk-tech:1', payload(1000), {
      globalLimitBytes: limit,
      now: 1_000,
      protectKeys: ['tk-tech:1'],
    });
    await writeToolkitSessionEntry('tk-tech:2', payload(1000), {
      globalLimitBytes: limit,
      now: 2_000,
    });
    const third = await writeToolkitSessionEntry('tk-tech:3', payload(1000), {
      globalLimitBytes: limit,
      now: 3_000,
      protectKeys: ['tk-tech:1'],
    });

    expect(third.ok).toBe(true);
    // tk-tech:1 is protected, so the next-oldest toolkit entry goes instead.
    expect(third.evicted).toEqual(['tk-tech:2']);
    expect(mock.data['tk-tech:1']).toBeDefined();
    expect(mock.data['tk-tech:3']).toBeDefined();
    // The helper must never touch another module's session keys.
    expect(mock.data['unrelated-key']).toEqual(payload(50));
  });

  it('reports a real quota failure instead of swallowing it', async () => {
    mock.failSetWith = 'QUOTA_BYTES quota exceeded';
    const result = await writeToolkitSessionEntry('tk-tech:1', payload(1000));
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('quota');
    expect(getLastSessionStoreFailure()).toMatchObject({
      key: 'tk-tech:1',
      reason: 'quota',
    });
    expect(mock.data['tk-tech:1']).toBeUndefined();
  });

  it('replaces an existing entry without evicting it', async () => {
    const key = 'tk-tech:1';
    mock.data[key] = payload(1000);
    const result = await writeToolkitSessionEntry(key, payload(1200), {
      globalLimitBytes: 2500,
      now: 1_000,
    });
    expect(result.ok).toBe(true);
    expect(result.evicted).toEqual([]);
    expect(mock.data[key]).toEqual(payload(1200));
  });
});
