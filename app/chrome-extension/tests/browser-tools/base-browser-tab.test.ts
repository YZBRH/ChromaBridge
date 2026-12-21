// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseBrowserToolExecutor } from '../../entrypoints/background/tools/base-browser';

class TabResolver extends BaseBrowserToolExecutor {
  name = 'test_tab_resolver';

  async execute(): Promise<any> {
    return { content: [], isError: false };
  }

  resolve(tabId?: number) {
    return this.tryGetTab(tabId);
  }
}

let chromeMock: any;

beforeEach(() => {
  chromeMock = {
    tabs: {
      get: vi.fn(),
    },
    debugger: {
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
  (globalThis as any).chrome = chromeMock;
});

describe('BaseBrowserToolExecutor.tryGetTab', () => {
  it('returns null only when no tabId was requested (fallback allowed)', async () => {
    await expect(new TabResolver().resolve(undefined)).resolves.toBeNull();
    expect(chromeMock.tabs.get).not.toHaveBeenCalled();
  });

  it('returns the explicit tab when it exists', async () => {
    const tab = { id: 7, windowId: 3, url: 'https://example.com/' };
    chromeMock.tabs.get.mockResolvedValue(tab);

    await expect(new TabResolver().resolve(7)).resolves.toBe(tab);
    expect(chromeMock.tabs.get).toHaveBeenCalledWith(7);
  });

  it('throws TAB_NOT_FOUND for an explicit tabId that does not exist', async () => {
    chromeMock.tabs.get.mockRejectedValue(new Error('No tab with id: 99'));

    await expect(new TabResolver().resolve(99)).rejects.toThrow(/Tab not found: 99/);
  });
});
