// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clickTool } from '../../entrypoints/background/tools/browser/interaction';

const cdpMock = vi.hoisted(() => ({
  withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => Promise<void>) => fn()),
  sendCommand: vi.fn(async () => ({})),
}));

vi.mock('@/utils/cdp-session-manager', () => ({ cdpSessionManager: cdpMock }));

interface SentMessage {
  action: string;
  [key: string]: any;
}

const state: {
  messages: SentMessage[];
  options: Array<{ action: string; options: any }>;
  labelResponse: any;
  clickResponse: any;
  pointResponse: any;
} = {
  messages: [],
  options: [],
  labelResponse: { success: true, ref: 'ref_9', label: 'Save', role: 'button', matchCount: 2 },
  pointResponse: { success: true, x: 42, y: 24 },
  clickResponse: {
    success: true,
    message: 'Element clicked successfully',
    elementInfo: { tagName: 'BUTTON', clickMethod: 'ref' },
    navigationOccurred: false,
    strategy: 'events',
  },
};

function body(result: any): any {
  return JSON.parse(result.content[0].text as string);
}

function errorText(result: any): string {
  return (result.content[0] as any).text as string;
}

beforeEach(() => {
  state.messages = [];
  state.options = [];
  state.labelResponse = {
    success: true,
    ref: 'ref_9',
    label: 'Save',
    role: 'button',
    matchCount: 2,
  };
  state.clickResponse = {
    success: true,
    message: 'Element clicked successfully',
    elementInfo: { tagName: 'BUTTON', clickMethod: 'ref' },
    navigationOccurred: false,
    strategy: 'events',
  };
  state.pointResponse = {
    success: true,
    x: 42,
    y: 24,
    elementInfo: { tagName: 'BUTTON', clickMethod: 'selector' },
    clickMethod: 'selector',
  };
  cdpMock.withSession.mockReset();
  cdpMock.withSession.mockImplementation(
    async (_tabId: number, _owner: string, fn: () => Promise<any>) => fn(),
  );
  cdpMock.sendCommand.mockReset();
  cdpMock.sendCommand.mockImplementation(async () => ({}));

  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 9,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn(async () => [{ id: 1, windowId: 9, active: true, url: 'https://example.com/' }]),
      sendMessage: vi.fn(async (_tabId: number, message: SentMessage, options?: any) => {
        if (String(message.action).endsWith('_ping')) return { status: 'pong' };
        state.messages.push(message);
        state.options.push({ action: message.action, options });
        if (message.action === 'findRefByLabel') return state.labelResponse;
        if (message.action === 'clickElement') return state.clickResponse;
        return {};
      }),
    },
    scripting: { executeScript: vi.fn(async () => [{ result: state.pointResponse }]) },
  };
});

function sent(action: string): SentMessage | undefined {
  return state.messages.find((message) => message.action === action);
}

describe('chrome_click_element label lookup', () => {
  it('resolves a label to a ref and forwards strategy', async () => {
    const result = await clickTool.execute({
      label: 'Save',
      selector: '#ignored',
      role: ['button', 'link'],
      nth: 1,
      caseInsensitive: true,
      strategy: 'native',
      tabId: 1,
    });

    const lookup = sent('findRefByLabel');
    expect(state.options.find((entry) => entry.action === 'findRefByLabel')?.options).toMatchObject(
      { frameId: 0 },
    );
    expect(lookup).toMatchObject({
      label: 'Save',
      role: ['button', 'link'],
      nth: 1,
      caseInsensitive: true,
    });

    const click = sent('clickElement');
    expect(click).toMatchObject({ ref: 'ref_9', strategy: 'native' });
    expect(click?.selector).toBeUndefined();

    const payload = body(result);
    expect(payload.success).toBe(true);
    expect(payload.clickMethod).toBe('label');
    expect(payload.strategy).toBe('events');
    expect(payload.label).toBe('Save');
    expect(payload.role).toBe('button');
    expect(payload.matchedCount).toBe(2);
  });

  it('returns label-lookup candidates when nothing matches', async () => {
    state.labelResponse = {
      success: false,
      message: 'No element matched label "Nope"',
      matchCount: 0,
      candidates: [],
    };

    const result = await clickTool.execute({ label: 'Nope', tabId: 1 });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Label lookup failed');
    expect(errorText(result)).toContain('No element matched label');
    expect(sent('clickElement')).toBeUndefined();
  });

  it('rejects label combined with coordinates', async () => {
    const result = await clickTool.execute({
      label: 'Save',
      coordinates: { x: 1, y: 2 },
      tabId: 1,
    });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('label cannot be combined with coordinates');
    expect(state.messages).toHaveLength(0);
  });

  it('requires at least one target', async () => {
    const result = await clickTool.execute({ tabId: 1 });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Provide label, ref, selector or coordinates');
  });

  it('defaults manual clicks to the events strategy', async () => {
    state.clickResponse.strategy = 'events';
    await clickTool.execute({ selector: '#go', tabId: 1 });

    expect(sent('clickElement')).toMatchObject({ selector: '#go', strategy: 'events' });
  });
});

describe('chrome_click_element trusted CDP click', () => {
  it('dispatches CDP mouse events instead of synthetic clicks', async () => {
    const result = await clickTool.execute({
      selector: '#go',
      trusted: true,
      tabId: 1,
    });

    expect(state.messages.find((message) => message.action === 'clickElement')).toBeUndefined();
    expect(cdpMock.withSession).toHaveBeenCalledWith(1, 'click-trusted', expect.any(Function));
    const calls = cdpMock.sendCommand.mock.calls as any[][];
    const methods = calls.map((call) => call[1]);
    expect(methods).toEqual([
      'Input.dispatchMouseEvent',
      'Input.dispatchMouseEvent',
      'Input.dispatchMouseEvent',
    ]);
    expect(calls[1][2]).toMatchObject({
      type: 'mousePressed',
      x: 42,
      y: 24,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    expect(calls[2][2]).toMatchObject({ type: 'mouseReleased', buttons: 0 });

    const payload = body(result);
    expect(payload.success).toBe(true);
    expect(payload.trusted).toBe(true);
    expect(payload.transport).toBe('cdp');
    expect(payload.coordinates).toEqual({ x: 42, y: 24 });
  });

  it('reports a clear error when the CDP channel is unavailable', async () => {
    cdpMock.withSession.mockRejectedValueOnce(new Error('Another debugger is already attached'));

    const result = await clickTool.execute({ selector: '#go', trusted: true, tabId: 1 });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Trusted (CDP) click failed');
    expect(errorText(result)).toContain('trusted:false');
  });

  it('rejects trusted clicks inside iframes', async () => {
    const result = await clickTool.execute({
      selector: '#go',
      trusted: true,
      frameId: 3,
      tabId: 1,
    });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('top-level frame');
    expect(cdpMock.withSession).not.toHaveBeenCalled();
  });

  it('skips click-helper injection for trusted clicks and resolves coordinates without scripts', async () => {
    const chromeMock = (globalThis as any).chrome;
    chromeMock.scripting.executeScript.mockClear();

    const result = await clickTool.execute({
      coordinates: { x: 12, y: 34 },
      trusted: true,
      tabId: 1,
    });

    expect(result.isError).toBe(false);
    expect(chromeMock.scripting.executeScript).not.toHaveBeenCalled();
    expect(cdpMock.sendCommand).toHaveBeenCalledWith(
      1,
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 12, y: 34 }),
    );
    const payload = body(result);
    expect(payload.coordinates).toEqual({ x: 12, y: 34 });
    expect(payload.clickMethod).toBe('coordinates');
    expect(payload.elementInfo).toMatchObject({ clickMethod: 'coordinates' });
  });

  it('trusted selector clicks do not inject click-helper.js', async () => {
    const chromeMock = (globalThis as any).chrome;
    chromeMock.scripting.executeScript.mockClear();

    const result = await clickTool.execute({ selector: '#go', trusted: true, tabId: 1 });

    expect(result.isError).toBe(false);
    const calls = chromeMock.scripting.executeScript.mock.calls as any[][];
    const injectedFiles = calls
      .map((call) => call[0]?.files)
      .filter((files) => Array.isArray(files))
      .flat();
    expect(injectedFiles).not.toContain('inject-scripts/click-helper.js');
  });

  it('resolves the click point after attaching the debugger session', async () => {
    const chromeMock = (globalThis as any).chrome;
    const order: string[] = [];
    cdpMock.withSession.mockImplementationOnce(
      async (_tabId: number, _owner: string, fn: () => Promise<any>) => {
        order.push('attach');
        return fn();
      },
    );
    chromeMock.scripting.executeScript.mockImplementationOnce(async () => {
      order.push('resolve');
      return [{ result: state.pointResponse }];
    });

    const result = await clickTool.execute({ selector: '#go', trusted: true, tabId: 1 });

    expect(result.isError).toBe(false);
    expect(order).toEqual(['attach', 'resolve']);
  });

  it('restores the previous active tab when dispatch fails', async () => {
    const chromeMock = (globalThis as any).chrome;
    chromeMock.tabs.get.mockImplementation(async (id: number) => ({
      id,
      windowId: 9,
      active: false,
      url: 'https://example.com/',
    }));
    chromeMock.tabs.query.mockResolvedValue([
      { id: 2, windowId: 9, active: true, url: 'https://previous.test/' },
    ]);
    chromeMock.tabs.update = vi.fn(async () => ({}));
    cdpMock.withSession.mockRejectedValueOnce(new Error('Another debugger is already attached'));

    const result = await clickTool.execute({ selector: '#go', trusted: true, tabId: 1 });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Trusted (CDP) click failed');
    expect(errorText(result)).toContain('trusted:false');
    expect(chromeMock.tabs.update.mock.calls).toEqual([
      [1, { active: true }],
      [2, { active: true }],
    ]);
  });

  it('reports activation failures instead of dispatching into an inactive tab', async () => {
    const chromeMock = (globalThis as any).chrome;
    chromeMock.tabs.get.mockResolvedValue({
      id: 1,
      windowId: 9,
      active: false,
      url: 'https://example.com/',
    });
    chromeMock.tabs.query.mockResolvedValue([
      { id: 2, windowId: 9, active: true, url: 'https://previous.test/' },
    ]);
    chromeMock.tabs.update = vi.fn(async () => {
      throw new Error('No tab with id: 1');
    });
    cdpMock.sendCommand.mockClear();

    const result = await clickTool.execute({ selector: '#go', trusted: true, tabId: 1 });

    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('Failed to activate tab 1');
    expect(errorText(result)).toContain('trusted:false');
    expect(cdpMock.withSession).not.toHaveBeenCalled();
    expect(cdpMock.sendCommand).not.toHaveBeenCalled();
  });

  it('serializes trusted clicks per window', async () => {
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    cdpMock.withSession.mockImplementation(
      async (tabId: number, _owner: string, fn: () => Promise<any>) => {
        active++;
        maxActive = Math.max(maxActive, active);
        order.push(`start:${tabId}`);
        try {
          await new Promise((resolve) => setTimeout(resolve, 20));
          return await fn();
        } finally {
          active--;
          order.push(`end:${tabId}`);
        }
      },
    );

    const [first, second] = await Promise.all([
      clickTool.execute({ selector: '#a', trusted: true, tabId: 1 }),
      clickTool.execute({ selector: '#b', trusted: true, tabId: 2 }),
    ]);

    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    expect(maxActive).toBe(1);
    expect(order).toHaveLength(4);
    expect(order[1]).toMatch(/^end:/);
    expect(order[2]).toMatch(/^start:/);
  });

  it('rejects malformed coordinates before resolving or dispatching', async () => {
    const result = await clickTool.execute({
      coordinates: { x: Number.NaN, y: 10 },
      trusted: true,
      tabId: 1,
    });
    expect(result.isError).toBe(true);
    expect(errorText(result)).toContain('coordinates must be finite numbers');
    expect(cdpMock.withSession).not.toHaveBeenCalled();
  });

  it('detects trusted navigation via tabs.onUpdated events', async () => {
    const chromeMock = (globalThis as any).chrome;
    const listeners: Array<(tabId: number, changeInfo: any, tab?: any) => void> = [];
    chromeMock.tabs.onUpdated = {
      addListener: vi.fn((listener: any) => listeners.push(listener)),
      removeListener: vi.fn((listener: any) => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      }),
    };
    chromeMock.tabs.get.mockResolvedValue({
      id: 1,
      windowId: 9,
      active: true,
      url: 'https://example.com/',
      status: 'complete',
    });

    const pending = clickTool.execute({
      selector: '#go',
      trusted: true,
      tabId: 1,
      waitForNavigation: true,
      timeout: 2000,
    });
    setTimeout(() => {
      for (const listener of [...listeners]) {
        listener(1, { status: 'loading', url: 'https://example.com/next' }, undefined);
        listener(
          1,
          { status: 'complete', url: 'https://example.com/next' },
          { id: 1, url: 'https://example.com/next' },
        );
      }
    }, 20);

    const result = await pending;
    expect(body(result).navigationOccurred).toBe(true);
    expect(chromeMock.tabs.onUpdated.addListener).toHaveBeenCalled();
    expect(chromeMock.tabs.onUpdated.removeListener).toHaveBeenCalled();
  });
});
