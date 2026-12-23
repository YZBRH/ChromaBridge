// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const pauseState = vi.hoisted(() => ({ tabs: new Set<number>() }));

vi.mock('@/utils/cdp-session-manager', () => {
  class CDPPagePausedError extends Error {
    constructor(
      public readonly tabId: number,
      public readonly toolName?: string,
    ) {
      super(
        `Page is paused at a debugger breakpoint on tab ${tabId} (${toolName} blocked). ` +
          '页面已暂停，请先 resume：call chrome_debugger_control with action="resume" first.',
      );
      this.name = 'CDPPagePausedError';
    }
  }
  return {
    CDPPagePausedError,
    cdpSessionManager: {
      isPaused: (tabId: number) => pauseState.tabs.has(tabId),
      attach: vi.fn(async () => undefined),
      detach: vi.fn(async () => undefined),
      sendCommand: vi.fn(async () => ({})),
      withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
      markPaused: vi.fn(),
      markResumed: vi.fn(),
      getPauseInfo: vi.fn(),
      getPausedTabIds: vi.fn(() => Array.from(pauseState.tabs)),
      getPauseTtlMs: vi.fn(() => 300000),
      onSessionCleared: vi.fn(() => () => undefined),
      onPauseEnded: vi.fn(() => () => undefined),
    },
  };
});

import { handleCallTool } from '../../entrypoints/background/tools/index';

beforeEach(() => {
  pauseState.tabs.clear();
  (chrome.tabs.query as any).mockResolvedValue([{ id: 55, url: 'https://a.test/' }]);
  (chrome.tabs.get as any).mockImplementation(async (id: number) => ({
    id,
    url: 'https://a.test/',
  }));
});

describe('debugger pause gate', () => {
  it('fast-fails renderer tools on a paused tab with a resume hint', async () => {
    pauseState.tabs.add(55);
    const res = await handleCallTool({
      name: 'chrome_javascript',
      args: { tabId: 55, code: '1 + 1' },
    });
    expect(res.isError).toBe(true);
    const text = (res.content[0] as any).text as string;
    expect(text).toContain('Page is paused');
    expect(text).toContain('页面已暂停，请先 resume');
    expect(text).toContain('chrome_javascript');
    expect(text).toContain('chrome_debugger_control');
  });

  it('resolves the active tab when tabId is omitted', async () => {
    pauseState.tabs.add(55);
    const res = await handleCallTool({ name: 'chrome_console', args: {} });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/chrome_console blocked|chrome_console/);
    expect((res.content[0] as any).text).toContain('页面已暂停，请先 resume');
  });

  it('does not block debugger tools or tools targeting a different tab', async () => {
    pauseState.tabs.add(55);
    const debuggerRes = await handleCallTool({
      name: 'chrome_debugger_breakpoint',
      args: { action: 'list', tabId: 55 },
    });
    expect(debuggerRes.isError).toBeFalsy();
    expect(JSON.parse((debuggerRes.content[0] as any).text).success).toBe(true);

    const otherTab = await handleCallTool({
      name: 'chrome_init_script',
      args: { action: 'bogus', tabId: 56 },
    });
    expect(otherTab.isError).toBe(true);
    expect((otherTab.content[0] as any).text).toMatch(/action must be one of/);
    expect((otherTab.content[0] as any).text).not.toContain('页面已暂停');
  });

  it('allows calls when no tab is paused', async () => {
    const res = await handleCallTool({
      name: 'chrome_init_script',
      args: { action: 'bogus', tabId: 55 },
    });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/action must be one of/);
  });

  it('treats null/non-number tabId as the active tab instead of bypassing the gate', async () => {
    pauseState.tabs.add(55);
    for (const tabId of [null, '55', undefined, NaN]) {
      const res = await handleCallTool({
        name: 'chrome_console',
        args: { tabId },
      });
      expect(res.isError).toBe(true);
      expect((res.content[0] as any).text).toContain('页面已暂停，请先 resume');
    }
  });

  it('falls back to lastFocusedWindow/active queries when currentWindow is empty', async () => {
    pauseState.tabs.add(55);
    (chrome.tabs.query as any).mockImplementation(async (query: any) => {
      if (query?.currentWindow) return [];
      if (query?.lastFocusedWindow) return [{ id: 55, url: 'https://a.test/' }];
      return [{ id: 55, url: 'https://a.test/' }];
    });
    const res = await handleCallTool({ name: 'chrome_console', args: {} });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toContain('页面已暂停，请先 resume');
  });

  it('rejects invalid tabId values in javascript and init-script tools instead of falling back', async () => {
    for (const tabId of [null, '55', NaN, -1, 1.5]) {
      const js = await handleCallTool({
        name: 'chrome_javascript',
        args: { tabId, code: '1 + 1' },
      });
      expect(js.isError).toBe(true);
      expect((js.content[0] as any).text).toContain('tabId must be a non-negative integer');

      const init = await handleCallTool({
        name: 'chrome_init_script',
        args: { action: 'list', tabId },
      });
      expect(init.isError).toBe(true);
      expect((init.content[0] as any).text).toContain('tabId must be a non-negative integer');
    }
    // Omitting tabId still resolves the active tab.
    const ok = await handleCallTool({ name: 'chrome_init_script', args: { action: 'list' } });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse((ok.content[0] as any).text).success).toBe(true);
  });

  it('fails closed when no active tab can be resolved but a tab is paused', async () => {
    pauseState.tabs.add(55);
    (chrome.tabs.query as any).mockRejectedValue(new Error('no focused window'));
    const res = await handleCallTool({ name: 'chrome_console', args: {} });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toContain('页面已暂停，请先 resume');
  });
});
