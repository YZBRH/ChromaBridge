// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { navigateTool } from '../../entrypoints/background/tools/browser/common';

let chromeMock: any;

beforeEach(() => {
  chromeMock = {
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 5, windowId: 1, url: 'https://example.com/' }]),
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: false,
        status: 'complete',
        url: 'https://example.com/',
        title: 'Example',
      })),
      create: vi.fn().mockResolvedValue({ id: 6, windowId: 2, url: 'https://example.com/' }),
      update: vi.fn().mockResolvedValue({}),
      reload: vi.fn().mockResolvedValue(undefined),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    windows: {
      create: vi.fn().mockResolvedValue({
        id: 2,
        tabs: [{ id: 6, windowId: 2, url: 'https://example.com/' }],
      }),
      getLastFocused: vi.fn().mockResolvedValue({ id: 2 }),
      update: vi.fn().mockResolvedValue({}),
    },
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), remove: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    debugger: {
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      id: 'test-extension-id',
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
  (globalThis as any).chrome = chromeMock;
});

describe('chrome_navigate existing-tab reuse', () => {
  it('does not reuse an open tab when newWindow is requested', async () => {
    const res = await navigateTool.execute({
      url: 'https://example.com/',
      newWindow: true,
      width: 640,
      height: 480,
    });

    expect(res.isError).toBe(false);
    expect(chromeMock.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/', width: 640, height: 480 }),
    );
    expect(chromeMock.tabs.update).not.toHaveBeenCalled();
  });

  it('does not reuse an open tab when width/height imply a new window', async () => {
    const res = await navigateTool.execute({
      url: 'https://example.com/',
      width: 500,
      height: 400,
    });

    expect(res.isError).toBe(false);
    expect(chromeMock.windows.create).toHaveBeenCalledWith(
      expect.objectContaining({ width: 500, height: 400 }),
    );
    expect(chromeMock.tabs.update).not.toHaveBeenCalled();
  });
});
