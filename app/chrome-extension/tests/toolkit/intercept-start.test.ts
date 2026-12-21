import { describe, expect, it, vi } from 'vitest';
import { startIntercept, stopIntercept } from '@/entrypoints/background/toolkit/intercept';

describe('startIntercept server-side pattern normalization', () => {
  it('normalizes a bare path before Fetch.enable', async () => {
    const dbg = chrome.debugger as unknown as {
      getTargets: ReturnType<typeof vi.fn>;
      sendCommand: ReturnType<typeof vi.fn>;
    };
    dbg.getTargets = vi.fn().mockResolvedValue([]);
    (chrome.tabs as unknown as { get: ReturnType<typeof vi.fn> }).get = vi
      .fn()
      .mockResolvedValue({ id: 9501, url: 'https://target.test/page', windowId: 1 });
    (chrome.tabs as unknown as { onActivated: object }).onActivated = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    // restoreMocks resets the global sendMessage mock, and keepalive touches
    // the offscreen document; keep both no-op and resolvable.
    (chrome.runtime as unknown as { sendMessage: ReturnType<typeof vi.fn> }).sendMessage = vi
      .fn()
      .mockResolvedValue(undefined);
    (chrome.runtime as unknown as { getContexts: ReturnType<typeof vi.fn> }).getContexts = vi
      .fn()
      .mockResolvedValue([]);
    (chrome as unknown as { offscreen: object }).offscreen = {
      createDocument: vi.fn().mockResolvedValue(undefined),
      closeDocument: vi.fn().mockResolvedValue(undefined),
    };
    (chrome.storage as unknown as { session: object }).session = {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    };

    const result = await startIntercept(9501, { urlPattern: '/api/*' });
    expect(result.session?.urlPattern).toBe('*/api/*');

    const enable = dbg.sendCommand.mock.calls.find((call: unknown[]) => call[1] === 'Fetch.enable');
    expect(enable?.[2]).toMatchObject({ patterns: [{ urlPattern: '*/api/*' }] });

    const stopped = await stopIntercept(9501);
    expect(stopped.stopped).toBe(true);
  });
});
