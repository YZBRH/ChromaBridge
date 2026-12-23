// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BaseBrowserToolExecutor } from '../../entrypoints/background/tools/base-browser';

class HelperTool extends BaseBrowserToolExecutor {
  name = 'chrome_computer';
  async execute(): Promise<any> {
    return { content: [], isError: false };
  }
  inject(
    files: string[],
    injectImmediately = false,
    world: 'MAIN' | 'ISOLATED' = 'ISOLATED',
    allFrames = false,
    frameIds?: number[],
  ) {
    return this.injectContentScript(1, files, injectImmediately, world, allFrames, frameIds);
  }
  message(tabId: number, message: any, frameId?: number) {
    return this.sendMessageToTab(tabId, message, frameId);
  }
}

let chromeMock: any;

beforeEach(() => {
  chromeMock = {
    tabs: {
      sendMessage: vi.fn(),
    },
    scripting: {
      executeScript: vi.fn().mockResolvedValue([{ result: true }]),
    },
  };
  (globalThis as any).chrome = chromeMock;
});

describe('injectContentScript ping mapping', () => {
  it('pings web-fetcher-helper with its own chrome_web_fetcher_ping action', async () => {
    chromeMock.tabs.sendMessage.mockImplementation(async (_tabId: number, message: any) => {
      if (message.action === 'chrome_web_fetcher_ping') return { status: 'pong' };
      throw new Error(`unexpected ping ${message.action}`);
    });

    await new HelperTool().inject(['inject-scripts/web-fetcher-helper.js']);

    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledTimes(1);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(1, {
      action: 'chrome_web_fetcher_ping',
    });
    expect(chromeMock.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('pings wait-helper and accessibility helpers with their own actions even under chrome_computer', async () => {
    const seen: string[] = [];
    chromeMock.tabs.sendMessage.mockImplementation(async (_tabId: number, message: any) => {
      seen.push(message.action);
      return { status: 'pong' };
    });

    const tool = new HelperTool();
    await tool.inject(['inject-scripts/wait-helper.js']);
    await tool.inject(
      ['inject-scripts/accessibility-tree-helper.js'],
      false,
      'ISOLATED',
      false,
      [3],
    );

    expect(seen).toEqual(['wait_helper_ping', 'chrome_read_page_ping']);
    expect(chromeMock.tabs.sendMessage).toHaveBeenNthCalledWith(
      2,
      1,
      { action: 'chrome_read_page_ping' },
      { frameId: 3 },
    );
    expect(chromeMock.scripting.executeScript).not.toHaveBeenCalled();
  });

  it('falls back to `<tool>_ping` for unmapped helper files', async () => {
    chromeMock.tabs.sendMessage.mockResolvedValue({ status: 'pong' });

    await new HelperTool().inject(['inject-scripts/custom-helper.js']);

    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(1, {
      action: 'chrome_computer_ping',
    });
  });

  it('injects the script when the helper ping misses', async () => {
    chromeMock.tabs.sendMessage.mockRejectedValue(new Error('no receiver'));

    await new HelperTool().inject(['inject-scripts/click-helper.js']);

    expect(chromeMock.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: 1 },
        files: ['inject-scripts/click-helper.js'],
        world: 'ISOLATED',
      }),
    );
  });
});

describe('sendMessageToTab timeout', () => {
  it('times out with tab, action and stage context instead of hanging', async () => {
    vi.useFakeTimers();
    try {
      chromeMock.tabs.sendMessage.mockImplementation(() => new Promise(() => {}));
      const promise = new HelperTool().message(42, { action: 'generateAccessibilityTree' });
      const assertion = expect(promise).rejects.toThrow(
        /Message to tab 42 timed out after 30000ms \(action=generateAccessibilityTree, stage=send_message_to_content_script\)/,
      );
      await vi.advanceTimersByTimeAsync(30_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('extends the deadline from a message timeout argument', async () => {
    vi.useFakeTimers();
    try {
      chromeMock.tabs.sendMessage.mockImplementation(() => new Promise(() => {}));
      const promise = new HelperTool().message(7, { action: 'waitForText', timeout: 60000 });
      let settled = false;
      promise.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await vi.advanceTimersByTimeAsync(64_999);
      expect(settled).toBe(false);
      const assertion = expect(promise).rejects.toThrow(
        /timed out after 65000ms \(action=waitForText, stage=send_message_to_content_script\)/,
      );
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});
