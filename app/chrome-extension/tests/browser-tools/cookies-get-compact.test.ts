// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cookiesTool } from '../../entrypoints/background/tools/browser/cookies';

let cookies: any[];

function installChrome(list: any[]) {
  cookies = list;
  (globalThis as any).chrome = {
    cookies: {
      getAll: vi.fn(async () => cookies),
      remove: vi.fn(async () => ({ name: 'x' })),
      set: vi.fn(),
    },
    tabs: { get: vi.fn(), query: vi.fn(async () => []) },
    debugger: {
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
}

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

const COOKIES = [
  {
    name: 'sid',
    value: 'secret-1',
    domain: '.example.com',
    path: '/',
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    session: false,
    expirationDate: 1700000000,
    hostOnly: false,
  },
  {
    name: 'theme',
    value: 'dark',
    domain: '.example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    sameSite: 'lax',
    session: true,
  },
  {
    name: 'chips',
    value: 'partitioned',
    domain: 'example.com',
    path: '/',
    secure: true,
    httpOnly: false,
    sameSite: 'no_restriction',
    session: true,
    partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false },
  },
];

beforeEach(() => installChrome(COOKIES));

describe('chrome_cookies get compaction', () => {
  it('defaults to a metadata projection without values', async () => {
    const res = await cookiesTool.execute({ action: 'get', url: 'https://example.com/' });

    const payload = body(res);
    expect(payload.count).toBe(3);
    expect(payload.totalMatched).toBe(3);
    expect(payload.truncated).toBe(false);
    expect(payload.nextOffset).toBeNull();
    const first = payload.cookies[0];
    expect(first).toMatchObject({
      name: 'sid',
      domain: '.example.com',
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      session: false,
      expirationDate: 1700000000,
    });
    expect(first).not.toHaveProperty('value');
    expect(first).not.toHaveProperty('hostOnly');
    // partitionKey is only present on partitioned cookies.
    expect(payload.cookies[2].partitionKey).toEqual({
      topLevelSite: 'https://example.com',
      hasCrossSiteAncestor: false,
    });
  });

  it('includeValues adds the value without full detail', async () => {
    const res = await cookiesTool.execute({
      action: 'get',
      url: 'https://example.com/',
      includeValues: true,
    });

    const payload = body(res);
    expect(payload.cookies[0].value).toBe('secret-1');
    expect(payload.cookies[0]).not.toHaveProperty('hostOnly');
  });

  it('applies limit/offset and reports totalMatched/truncated/nextOffset', async () => {
    const res = await cookiesTool.execute({
      action: 'get',
      url: 'https://example.com/',
      limit: 1,
      offset: 1,
    });

    const payload = body(res);
    expect(payload.count).toBe(1);
    expect(payload.totalMatched).toBe(3);
    expect(payload.offset).toBe(1);
    expect(payload.limit).toBe(1);
    expect(payload.truncated).toBe(true);
    expect(payload.nextOffset).toBe(2);
    expect(payload.cookies[0].name).toBe('theme');
  });

  it('details=true returns full cookie objects', async () => {
    const res = await cookiesTool.execute({
      action: 'get',
      url: 'https://example.com/',
      details: true,
      limit: 1,
    });

    const payload = body(res);
    expect(payload.cookies[0]).toMatchObject({
      name: 'sid',
      value: 'secret-1',
      hostOnly: false,
    });
  });
});
