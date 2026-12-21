import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitForNavigation } from '@/entrypoints/background/record-replay/rr-utils';

describe('waitForNavigation tab targeting', () => {
  beforeEach(() => {
    (globalThis.chrome.tabs.get as ReturnType<typeof vi.fn>).mockReset();
    (globalThis.chrome.tabs.query as ReturnType<typeof vi.fn>).mockReset();
    (globalThis.chrome.tabs.onUpdated.addListener as ReturnType<typeof vi.fn>).mockClear();
  });

  it('observes the explicit run tab, not the active tab', async () => {
    (globalThis.chrome.tabs.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 7,
      status: 'complete',
      url: 'https://old.example/',
    });

    // Same URL as the pre-step URL: must wait for a real transition. We only
    // assert the tab lookup used the supplied id and did not query the active tab.
    const promise = waitForNavigation(1000, 'https://old.example/', 7).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(globalThis.chrome.tabs.get).toHaveBeenCalledWith(7);
    expect(globalThis.chrome.tabs.query).not.toHaveBeenCalled();

    // Resolve the pending listener wait via a tab update.
    const listeners = (globalThis.chrome.tabs.onUpdated.addListener as ReturnType<typeof vi.fn>)
      .mock.calls;
    for (const [fn] of listeners) {
      fn(7, { status: 'complete', url: 'https://new.example/' });
    }
    await promise;
  });

  it('resolves immediately when the fast navigation already completed', async () => {
    (globalThis.chrome.tabs.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 7,
      status: 'complete',
      url: 'https://new.example/',
    });

    await expect(waitForNavigation(5000, 'https://old.example/', 7)).resolves.toBeUndefined();
    expect(globalThis.chrome.tabs.get).toHaveBeenCalledWith(7);
    expect(globalThis.chrome.tabs.onUpdated.addListener).not.toHaveBeenCalled();
  });
});
