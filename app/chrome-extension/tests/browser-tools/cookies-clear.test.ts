// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cookiesTool } from '../../entrypoints/background/tools/browser/cookies';

let chromeMock: any;

function installChrome(cookies: any[] = [], removeImpl?: (details: any) => any) {
  chromeMock = {
    cookies: {
      getAll: vi.fn().mockResolvedValue(cookies),
      remove: vi.fn(removeImpl || (async () => ({ name: 'x' }))),
      set: vi.fn(),
    },
    tabs: {
      get: vi.fn(),
      query: vi.fn().mockResolvedValue([]),
    },
    debugger: {
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
  (globalThis as any).chrome = chromeMock;
}

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => installChrome());

describe('chrome_cookies clear', () => {
  it('refuses an unfiltered clear without all:true', async () => {
    const res = await cookiesTool.execute({ action: 'clear' });

    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/all:true/);
    expect(chromeMock.cookies.getAll).not.toHaveBeenCalled();
  });

  it('allows an unfiltered clear with all:true', async () => {
    const res = await cookiesTool.execute({ action: 'clear', all: true });

    expect(res.isError).toBe(false);
    expect(chromeMock.cookies.getAll).toHaveBeenCalled();
  });

  it('counts only cookies that were actually removed (non-null result)', async () => {
    installChrome(
      [
        { name: 'a', domain: '.example.com', path: '/', secure: true, storeId: '0' },
        { name: 'b', domain: '.example.com', path: '/', secure: true, storeId: '0' },
      ],
      async (details: any) => (details.name === 'a' ? null : { name: details.name }),
    );

    const res = await cookiesTool.execute({ action: 'clear', url: 'https://example.com/' });

    expect(res.isError).toBe(false);
    const payload = body(res);
    expect(payload.matched).toBe(2);
    expect(payload.removed).toBe(1);
  });

  it('passes the cookie partitionKey through to remove', async () => {
    const partitionKey = { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false };
    installChrome([
      {
        name: 'a',
        domain: '.example.com',
        path: '/',
        secure: true,
        storeId: '0',
        partitionKey,
      },
    ]);

    await cookiesTool.execute({ action: 'clear', domain: 'example.com' });

    expect(chromeMock.cookies.remove).toHaveBeenCalledWith(
      expect.objectContaining({ partitionKey }),
    );
  });
});
