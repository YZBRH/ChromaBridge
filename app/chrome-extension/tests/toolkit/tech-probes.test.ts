// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { TechDb } from '@/common/toolkit/tech-matcher';

// WXT auto-imports `defineContentScript`; provide it before loading the entry.
vi.stubGlobal('defineContentScript', (definition: unknown) => definition);

let tech: typeof import('@/entrypoints/toolkit-tech.content');

beforeAll(async () => {
  tech = await import('@/entrypoints/toolkit-tech.content');
});

function responseMock(body: string, overrides: Partial<Response> = {}): Response {
  return {
    ok: true,
    url: 'https://example.com/probe.txt',
    headers: new Headers(),
    body: null,
    text: async () => body,
    ...overrides,
  } as unknown as Response;
}

function dbWithProbes(paths: string[], robots = false): TechDb {
  const technologies: TechDb['technologies'] = {};
  paths.forEach((path, index) => {
    technologies[`Probe ${index}`] = { probe: { [path]: '' } };
  });
  if (robots) technologies.Robots = { robots: ['Disallow: /'] };
  return { technologies, categories: {} };
}

describe('network probe gate', () => {
  const base = {
    controlsKnown: true,
    techEnabled: true,
    excluded: false,
    topFrame: true,
    protocol: 'https:',
  };

  it('allows probes only for enabled, non-excluded, http(s) top frames', () => {
    expect(tech.canRunNetworkProbes(base)).toBe(true);
    expect(tech.canRunNetworkProbes({ ...base, controlsKnown: false })).toBe(false);
    expect(tech.canRunNetworkProbes({ ...base, techEnabled: false })).toBe(false);
    expect(tech.canRunNetworkProbes({ ...base, excluded: true })).toBe(false);
    expect(tech.canRunNetworkProbes({ ...base, topFrame: false })).toBe(false);
    expect(tech.canRunNetworkProbes({ ...base, protocol: 'chrome-extension:' })).toBe(false);
    expect(tech.canRunNetworkProbes({ ...base, protocol: 'file:' })).toBe(false);
  });
});

describe('same-origin probe URL guard', () => {
  it('resolves relative paths against the page origin', () => {
    expect(tech.sameOriginProbeUrl('/magento_version', 'https://shop.test/a/b')).toBe(
      'https://shop.test/magento_version',
    );
    expect(tech.sameOriginProbeUrl('probe.txt', 'https://shop.test/a/b')).toBe(
      'https://shop.test/a/probe.txt',
    );
  });

  it('rejects cross-origin and non-http(s) targets', () => {
    expect(tech.sameOriginProbeUrl('//evil.test/x', 'https://shop.test/')).toBeNull();
    expect(tech.sameOriginProbeUrl('https://evil.test/x', 'https://shop.test/')).toBeNull();
    expect(tech.sameOriginProbeUrl('/x', 'http://shop.test/')).not.toBeNull();
    expect(tech.sameOriginProbeUrl('http://shop.test/x', 'https://shop.test/')).toBeNull();
    expect(tech.sameOriginProbeUrl('javascript:alert(1)', 'https://shop.test/')).toBeNull();
    expect(tech.sameOriginProbeUrl('/x', 'chrome-extension://abc/page.html')).toBeNull();
  });
});

describe('bounded same-origin fetch', () => {
  it('uses same-origin credentials and no referrer', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      responseMock('magento'),
    );
    await tech.fetchTextWithCap('https://example.com/probe.txt', { fetchImpl });
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.credentials).toBe('same-origin');
    expect(init?.mode).toBe('same-origin');
    expect(init?.referrerPolicy).toBe('no-referrer');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('returns null on non-2xx responses', async () => {
    const fetchImpl = vi.fn(async () => responseMock('nope', { ok: false }));
    await expect(
      tech.fetchTextWithCap('https://example.com/probe.txt', { fetchImpl }),
    ).resolves.toBeNull();
  });

  it('rejects a response that redirected across origins', async () => {
    const fetchImpl = vi.fn(async () =>
      responseMock('magento', { url: 'https://evil.test/probe.txt' }),
    );
    await expect(
      tech.fetchTextWithCap('https://example.com/probe.txt', { fetchImpl }),
    ).resolves.toBeNull();
  });

  it('caps the response body size', async () => {
    const fetchImpl = vi.fn(async () => responseMock('x'.repeat(5000)));
    const text = await tech.fetchTextWithCap('https://example.com/probe.txt', {
      fetchImpl,
      maxBytes: 100,
    });
    expect(text).toHaveLength(100);
  });

  it('returns null instead of hanging when the fetch times out', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const started = Date.now();
    const text = await tech.fetchTextWithCap('https://example.com/slow', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 25,
    });
    expect(text).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('memoises a URL per document, including failures', async () => {
    const fetchImpl = vi.fn(async () => responseMock('magento'));
    const cache = new Map<string, Promise<string | null>>();
    const url = 'https://example.com/probe.txt';
    await Promise.all([
      tech.fetchCachedText(url, cache, { fetchImpl }),
      tech.fetchCachedText(url, cache, { fetchImpl }),
    ]);
    await tech.fetchCachedText(url, cache, { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('dataset probe planning', () => {
  it('deduplicates paths and never plans more than three probes', () => {
    const db = dbWithProbes(['/a', '/b', '/a', '/c', '/d', '/e']);
    expect(tech.collectProbePaths(db)).toEqual(['/a', '/b', '/c']);
    expect(tech.collectProbePaths(db, 2)).toEqual(['/a', '/b']);
  });

  it('only requests robots when the dataset has robots rules', () => {
    expect(tech.dbHasRobotsRules(dbWithProbes(['/a']))).toBe(false);
    expect(tech.dbHasRobotsRules(dbWithProbes(['/a'], true))).toBe(true);
  });
});

function ruleList(rules: Array<{ cssText: string }>): CSSRuleList {
  return {
    length: rules.length,
    item: (index: number) => rules[index] ?? null,
  } as unknown as CSSRuleList;
}

function sheet(rules: CSSRuleList | (() => never)): CSSStyleSheet {
  return {
    disabled: false,
    get cssRules() {
      if (typeof rules === 'function') return rules();
      return rules;
    },
  } as unknown as CSSStyleSheet;
}

describe('CSSOM evidence collection', () => {
  it('collects regular, nested and adopted style sheets', () => {
    const nested = ruleList([{ cssText: '.inner{--nested-token:1}' }]);
    const grouping = {
      cssText: '.outer{}',
      cssRules: nested,
    };
    const regular = sheet(ruleList([grouping]));
    const adopted = sheet(ruleList([{ cssText: ':root{--adopted-token:1}' }]));

    const root = {
      styleSheets: [regular],
      adoptedStyleSheets: [adopted],
    } as unknown as Document;

    const css = tech.collectCssText([root]);
    expect(css.join('\n')).toContain('--adopted-token');
    expect(css.join('\n')).toContain('--nested-token');
  });

  it('skips cross-origin sheets that throw SecurityError', () => {
    const blocked = sheet(() => {
      throw new DOMException('cross-origin', 'SecurityError');
    });
    const readable = sheet(ruleList([{ cssText: '.mui{--brand-token:1}' }]));
    const root = {
      styleSheets: [blocked, readable],
      adoptedStyleSheets: [],
    } as unknown as Document;

    expect(() => tech.collectCssText([root])).not.toThrow();
    expect(tech.collectCssText([root]).join('\n')).toContain('--brand-token');
  });

  it('caps total CSS characters', () => {
    const readable = sheet(ruleList([{ cssText: 'x'.repeat(1000) }]));
    const root = { styleSheets: [readable], adoptedStyleSheets: [] } as unknown as Document;
    const css = tech.collectCssText([root], 50);
    expect(css.join('')).toHaveLength(50);
  });
});

describe('scan dataset loading and fallback', () => {
  const scanBody = { technologies: { ScanOnly: { cats: [1] } }, categories: {} };
  const fullBody = { technologies: { FullDb: { cats: [1] } }, categories: {} };
  const getUrl = (path: string) => `chrome-extension://test/${path}`;

  function jsonResponse(body: unknown, ok = true): Response {
    return {
      ok,
      url: 'chrome-extension://test/toolkit/tech/db.json',
      headers: new Headers(),
      json: async () => body,
    } as unknown as Response;
  }

  it('prefers the scan-only database when it loads', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => jsonResponse(scanBody));
    const result = await tech.loadTechDbWithFallback(getUrl, fetchImpl);
    expect(result.source).toBe('scan');
    expect(result.db).toEqual(scanBody);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('chrome-extension://test/toolkit/tech/db.scan.json');
  });

  it('falls back to the full database when the scan copy is missing', async () => {
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith('db.scan.json') ? jsonResponse(null, false) : jsonResponse(fullBody),
    );
    const result = await tech.loadTechDbWithFallback(getUrl, fetchImpl);
    expect(result.source).toBe('full');
    expect(result.db).toEqual(fullBody);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('chrome-extension://test/toolkit/tech/db.json');
  });

  it('falls back when the scan copy throws or has the wrong shape', async () => {
    const throwing = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).endsWith('db.scan.json')) throw new Error('network');
      return jsonResponse(fullBody);
    });
    expect((await tech.loadTechDbWithFallback(getUrl, throwing)).source).toBe('full');

    const wrongShape = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith('db.scan.json')
        ? jsonResponse({ categories: {} })
        : jsonResponse(fullBody),
    );
    expect((await tech.loadTechDbWithFallback(getUrl, wrongShape)).source).toBe('full');
  });

  it('reports none when both databases fail', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(null, false));
    const result = await tech.loadTechDbWithFallback(getUrl, fetchImpl);
    expect(result).toEqual({ db: null, source: 'none' });
  });
});
