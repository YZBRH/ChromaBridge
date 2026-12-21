import { describe, expect, test } from '@jest/globals';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  DEFAULT_TOOLS_CACHE_TTL_MS,
  ToolsListCache,
  createToolsListFetcher,
  resolveToolsCacheTtlMs,
  type ToolsListResult,
} from './stdio-proxy';

function makeResult(name: string): ToolsListResult {
  return {
    tools: [{ name, inputSchema: { type: 'object' } }],
  } as ToolsListResult;
}

describe('tools/list cache', () => {
  test('fresh cache hit avoids a second client call', async () => {
    let calls = 0;
    const cache = new ToolsListCache(
      async () => {
        calls += 1;
        return makeResult(`tool-${calls}`);
      },
      { ttlMs: () => 10_000, now: () => 0 },
    );

    const first = await cache.get();
    const second = await cache.get();

    expect(calls).toBe(1);
    expect(second).toBe(first);
    expect(cache.stats().hits).toBe(1);
    expect(cache.stats().misses).toBe(1);
    expect(cache.stats().cached).toBe(true);
  });

  test('TTL expiry refetches and never returns the stale result', async () => {
    let now = 1_000;
    let calls = 0;
    const cache = new ToolsListCache(
      async () => {
        calls += 1;
        return makeResult(`tool-${calls}`);
      },
      { ttlMs: () => 1_000, now: () => now },
    );

    const first = await cache.get();
    now += 999;
    expect(await cache.get()).toBe(first);
    expect(calls).toBe(1);

    // Exactly at the TTL boundary the entry is expired (strict "< ttl").
    now += 1;
    const third = await cache.get();
    expect(calls).toBe(2);
    expect(third).not.toBe(first);
  });

  test('a failed refresh after TTL rejects instead of serving stale data', async () => {
    let now = 0;
    let fail = false;
    let calls = 0;
    const cache = new ToolsListCache(
      async () => {
        calls += 1;
        if (fail) throw new Error('hub down');
        return makeResult(`tool-${calls}`);
      },
      { ttlMs: () => 100, now: () => now },
    );

    const first = await cache.get();
    now = 100;
    fail = true;
    await expect(cache.get()).rejects.toThrow('hub down');
    now = 101;
    fail = false;
    const recovered = await cache.get();
    expect(recovered).not.toBe(first);
    expect(calls).toBe(3);
  });

  test('single-flight coalesces concurrent calls into one client request', async () => {
    let calls = 0;
    let release!: (result: ToolsListResult) => void;
    const gate = new Promise<ToolsListResult>((resolve) => {
      release = resolve;
    });
    const cache = new ToolsListCache(
      () => {
        calls += 1;
        return gate;
      },
      { ttlMs: () => 10_000, now: () => 0 },
    );

    const first = cache.get();
    const second = cache.get();
    expect(calls).toBe(1);

    const result = makeResult('shared');
    release(result);
    expect(await first).toBe(result);
    expect(await second).toBe(result);
    expect(cache.stats().coalesced).toBe(1);

    // The guard is released once the shared request settles.
    expect(cache.stats().pending).toBe(false);
  });

  test('cache disabled calls the client every time', async () => {
    let calls = 0;
    const cache = new ToolsListCache(
      async () => {
        calls += 1;
        return makeResult(`tool-${calls}`);
      },
      { ttlMs: () => 0 },
    );

    const first = await cache.get();
    const second = await cache.get();

    expect(calls).toBe(2);
    expect(second).not.toBe(first);
    expect(cache.stats().cached).toBe(false);
  });

  test('prefetch populates the cache for the first client call', async () => {
    let calls = 0;
    const cache = new ToolsListCache(
      async () => {
        calls += 1;
        return makeResult(`tool-${calls}`);
      },
      { ttlMs: () => 10_000 },
    );

    await cache.prefetch();
    const result = await cache.get();

    expect(calls).toBe(1);
    expect(result.tools[0]?.name).toBe('tool-1');
    expect(cache.stats().prefetches).toBe(1);
    expect(cache.stats().hits).toBe(1);
  });

  test('prefetch swallows errors without leaving a stuck pending request', async () => {
    let calls = 0;
    const cache = new ToolsListCache(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('hub not ready');
        return makeResult('retry');
      },
      { ttlMs: () => 10_000 },
    );

    await expect(cache.prefetch()).resolves.toBeUndefined();
    expect(cache.stats().pending).toBe(false);

    const result = await cache.get();
    expect(result.tools[0]?.name).toBe('retry');
    expect(calls).toBe(2);
  });
});

describe('tools/list fetcher selection', () => {
  test('in-process provider is used and never creates an HTTP client', async () => {
    let providerCalls = 0;
    let connectCalls = 0;
    const provider = async (): Promise<ToolsListResult> => {
      providerCalls += 1;
      return makeResult('in-process');
    };
    const fetcher = createToolsListFetcher(
      'http://127.0.0.1:9/mcp',
      { listTools: provider },
      async () => {
        connectCalls += 1;
        throw new Error('HTTP client must not be used');
      },
    );

    const result = await fetcher();
    expect(providerCalls).toBe(1);
    expect(connectCalls).toBe(0);
    expect(result.tools[0]?.name).toBe('in-process');
  });

  test('without a provider the HTTP client path still works', async () => {
    let connectCalls = 0;
    const verifyHub = () => true;
    const fetcher = createToolsListFetcher(
      'http://127.0.0.1:9/mcp',
      { verifyHub },
      async (url, verify) => {
        connectCalls += 1;
        expect(url).toBe('http://127.0.0.1:9/mcp');
        expect(verify).toBe(verifyHub);
        return {
          listTools: async () => makeResult('over-http'),
        } as Pick<Client, 'listTools'>;
      },
    );

    const result = await fetcher();
    expect(connectCalls).toBe(1);
    expect(result.tools[0]?.name).toBe('over-http');
  });

  test('prefetch calls the provider exactly once and caches the result', async () => {
    let providerCalls = 0;
    const cache = new ToolsListCache(
      createToolsListFetcher('http://127.0.0.1:9/mcp', {
        listTools: async () => {
          providerCalls += 1;
          return makeResult(`provider-${providerCalls}`);
        },
      }),
      { ttlMs: () => 10_000, now: () => 0 },
    );

    await cache.prefetch();
    const first = await cache.get();
    const second = await cache.get();

    expect(providerCalls).toBe(1);
    expect(first.tools[0]?.name).toBe('provider-1');
    expect(second).toBe(first);
    expect(cache.stats()).toMatchObject({
      prefetches: 1,
      misses: 1,
      hits: 2,
      cached: true,
      pending: false,
    });
  });

  test('provider path still honours TTL expiry (no stale results)', async () => {
    let now = 0;
    let providerCalls = 0;
    const cache = new ToolsListCache(
      createToolsListFetcher('http://127.0.0.1:9/mcp', {
        listTools: async () => {
          providerCalls += 1;
          return makeResult(`provider-${providerCalls}`);
        },
      }),
      { ttlMs: () => 500, now: () => now },
    );

    const first = await cache.get();
    now = 499;
    expect(await cache.get()).toBe(first);
    now = 500;
    const expired = await cache.get();
    expect(expired).not.toBe(first);
    expect(providerCalls).toBe(2);
  });
});

describe('tools/list cache TTL resolution', () => {
  test('defaults to 10 seconds', () => {
    expect(resolveToolsCacheTtlMs({})).toBe(DEFAULT_TOOLS_CACHE_TTL_MS);
    expect(DEFAULT_TOOLS_CACHE_TTL_MS).toBe(10_000);
  });

  test('honours CHROME_MCP_TOOLS_CACHE_MS including 0 (disabled)', () => {
    expect(resolveToolsCacheTtlMs({ CHROME_MCP_TOOLS_CACHE_MS: '2500' })).toBe(2500);
    expect(resolveToolsCacheTtlMs({ CHROME_MCP_TOOLS_CACHE_MS: '0' })).toBe(0);
    expect(resolveToolsCacheTtlMs({ CHROME_MCP_TOOLS_CACHE_MS: '  ' })).toBe(
      DEFAULT_TOOLS_CACHE_TTL_MS,
    );
  });

  test('rejects invalid or negative overrides', () => {
    expect(resolveToolsCacheTtlMs({ CHROME_MCP_TOOLS_CACHE_MS: 'nope' })).toBe(
      DEFAULT_TOOLS_CACHE_TTL_MS,
    );
    expect(resolveToolsCacheTtlMs({ CHROME_MCP_TOOLS_CACHE_MS: '-5' })).toBe(
      DEFAULT_TOOLS_CACHE_TTL_MS,
    );
  });
});
