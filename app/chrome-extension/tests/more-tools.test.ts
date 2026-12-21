// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  elementMarkerTool,
  userScriptsTool,
  webEditorTool,
} from '../entrypoints/background/tools/browser/more-tools';

type AnyChrome = any;

function installChromeWithTabs(): AnyChrome {
  const chromeMock: AnyChrome = {
    tabs: {
      get: vi.fn().mockResolvedValue(null),
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn().mockResolvedValue(undefined),
    },
    scripting: {
      executeScript: vi.fn().mockResolvedValue([]),
    },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        set: vi.fn().mockResolvedValue(undefined),
        remove: vi.fn().mockResolvedValue(undefined),
      },
    },
  };
  (globalThis as any).chrome = chromeMock;
  return chromeMock;
}

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

let chromeMock: AnyChrome;

beforeEach(() => {
  chromeMock = installChromeWithTabs();
});

describe('more-tools target tab validation', () => {
  it('rejects non-positive / non-integer explicit tabId instead of falling back', async () => {
    for (const tabId of [0, -1, 1.5, '2', NaN, Infinity]) {
      const result = await webEditorTool.execute({ action: 'status', tabId });
      expect(result.isError).toBe(true);
      expect(body(result).success).toBe(false);
      expect(body(result).error).toMatch(/tabId must be a positive integer/);
    }
    // No tab lookup should have happened for invalid input.
    expect(chromeMock.tabs.get).not.toHaveBeenCalled();
  });

  it('rejects an explicit tab that does not exist and marks it unscannable', async () => {
    chromeMock.tabs.get.mockResolvedValueOnce(null);
    const result = await elementMarkerTool.execute({ action: 'status', tabId: 123 });
    expect(result.isError).toBe(true);
    expect(body(result).error).toMatch(/does not exist/);
    expect(body(result).error).toMatch(/unscannable/);
  });

  it('rejects an explicit non-http(s) tab', async () => {
    chromeMock.tabs.get.mockResolvedValueOnce({ id: 5, url: 'chrome://settings/' });
    const result = await elementMarkerTool.execute({ action: 'status', tabId: 5 });
    expect(result.isError).toBe(true);
    expect(body(result).error).toMatch(/not an http\(s\) page/);
  });

  it('uses only the active http(s) tab when tabId is omitted', async () => {
    chromeMock.tabs.query.mockResolvedValueOnce([{ id: 9, url: 'chrome://extensions/' }]);
    const noWeb = await elementMarkerTool.execute({});
    expect(noWeb.isError).toBe(true);
    expect(body(noWeb).error).toMatch(/no active http\(s\) tab/);

    chromeMock.tabs.query.mockResolvedValueOnce([{ id: 7, url: 'https://example.com/' }]);
    chromeMock.tabs.sendMessage.mockResolvedValueOnce({ status: 'pong', active: true });
    const ok = await elementMarkerTool.execute({});
    expect(ok.isError).toBe(false);
    expect(body(ok).tabId).toBe(7);
    expect(body(ok).active).toBe(true);
  });

  it('validates the run target before touching the script engine', async () => {
    const result = await userScriptsTool.execute({ action: 'run', id: 's1', tabId: 0 });
    expect(result.isError).toBe(true);
    expect(body(result).error).toMatch(/tabId must be a positive integer/);
  });

  it('returns JSON error envelopes for ordinary failures', async () => {
    const result = await webEditorTool.execute({ action: 'bogus' });
    expect(result.isError).toBe(true);
    expect(body(result)).toEqual({
      success: false,
      error: 'action must be one of: status, toggle',
    });
  });
});
