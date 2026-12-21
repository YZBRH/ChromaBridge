// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { waitForDownload } from '../../entrypoints/background/tools/browser/download';

let chromeMock: any;
let onChangedListener: ((delta: any) => void) | undefined;

function item(overrides: Record<string, unknown>): any {
  return {
    id: 1,
    filename: '/tmp/file.zip',
    url: 'https://example.com/file.zip',
    state: 'in_progress',
    startTime: new Date().toISOString(),
    ...overrides,
  };
}

beforeEach(() => {
  onChangedListener = undefined;
  const onCreated = { addListener: vi.fn(), removeListener: vi.fn() };
  const onChanged = {
    addListener: vi.fn((callback: (delta: any) => void) => {
      onChangedListener = callback;
    }),
    removeListener: vi.fn(),
  };
  chromeMock = {
    downloads: {
      onCreated,
      onChanged,
      search: vi.fn(async (query: any) => {
        if (query?.id) return [chromeMock.__items.find((i: any) => i.id === query.id)];
        return chromeMock.__items;
      }),
    },
    __items: [] as any[],
  };
  (globalThis as any).chrome = chromeMock;
});

describe('waitForDownload existing entries', () => {
  it('ignores a completed download that started long before the call', async () => {
    chromeMock.__items = [
      item({ id: 1, state: 'complete', startTime: new Date(Date.now() - 60_000).toISOString() }),
    ];

    await expect(waitForDownload({ timeoutMs: 40, waitForComplete: true })).rejects.toThrow(
      /timed out/,
    );
  });

  it('uses a completed download that started just before the call', async () => {
    chromeMock.__items = [
      item({ id: 3, state: 'complete', startTime: new Date(Date.now() - 1_000).toISOString() }),
    ];

    const result = await waitForDownload({ timeoutMs: 500, waitForComplete: true });

    expect(result.id).toBe(3);
    expect(result.state).toBe('complete');
  });

  it('returns a pre-existing in-progress download immediately when not waiting', async () => {
    chromeMock.__items = [
      item({ id: 7, state: 'in_progress', startTime: new Date(Date.now() - 1_000).toISOString() }),
    ];

    const result = await waitForDownload({ timeoutMs: 500, waitForComplete: false });

    expect(result.id).toBe(7);
    expect(result.state).toBe('in_progress');
  });

  it('waits for a pre-existing in-progress download to complete', async () => {
    chromeMock.__items = [
      item({ id: 9, state: 'in_progress', startTime: new Date(Date.now() - 1_000).toISOString() }),
    ];

    const pending = waitForDownload({ timeoutMs: 1000, waitForComplete: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    chromeMock.__items[0].state = 'complete';
    onChangedListener?.({ id: 9, state: { current: 'complete' } });

    const result = await pending;
    expect(result.id).toBe(9);
    expect(result.state).toBe('complete');
  });

  it('still accepts a download that starts after the call', async () => {
    chromeMock.__items = [
      item({ id: 11, state: 'in_progress', startTime: new Date(Date.now() + 1000).toISOString() }),
    ];

    const result = await waitForDownload({ timeoutMs: 500, waitForComplete: false });

    expect(result.id).toBe(11);
  });
});
