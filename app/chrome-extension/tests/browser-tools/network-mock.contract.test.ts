// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(async (_tabId: number, _method: string, _params?: any) => ({})),
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  debuggerListener: null as null | ((source: any, method: string, params: any) => void),
  tabRemovedListener: null as null | ((tabId: number) => void),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: mocks.attach,
    detach: mocks.detach,
    sendCommand: mocks.sendCommand,
  },
}));

import { networkMockTool } from '../../entrypoints/background/tools/browser/network-mock';

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

function callParams(method: string, tabId: number): any {
  const call = [...mocks.sendCommand.mock.calls]
    .reverse()
    .find(([id, name]) => id === tabId && name === method);
  return call?.[2];
}

function callsFor(method: string, tabId: number): any[] {
  return mocks.sendCommand.mock.calls
    .filter(([id, name]) => id === tabId && name === method)
    .map(([, , params]) => params);
}

async function addRule(tabId: number, overrides: Record<string, unknown> = {}) {
  return networkMockTool.execute({
    action: 'add',
    tabId,
    urlContains: '/api/',
    ...overrides,
  });
}

beforeEach(() => {
  mocks.sendCommand.mockClear();
  mocks.attach.mockClear();
  mocks.detach.mockClear();

  (globalThis as any).chrome = {
    debugger: {
      onEvent: {
        addListener: vi.fn((fn: any) => {
          mocks.debuggerListener = fn;
        }),
      },
    },
    tabs: {
      onRemoved: {
        addListener: vi.fn((fn: any) => {
          mocks.tabRemovedListener = fn;
        }),
      },
    },
  };
});

describe('chrome_network_mock validation', () => {
  it('rejects an unknown action', async () => {
    const res = await networkMockTool.execute({ action: 'bogus' as any, tabId: 1 });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/action must be one of/);
  });

  it('requires urlContains for add and validates regex syntax', async () => {
    const missing = await networkMockTool.execute({ action: 'add', tabId: 101 });
    expect(missing.isError).toBe(true);
    expect((missing.content[0] as any).text).toMatch(/urlContains is required/);

    const badRegex = await networkMockTool.execute({
      action: 'add',
      tabId: 101,
      urlContains: '(',
      regex: true,
    });
    expect(badRegex.isError).toBe(true);
    expect((badRegex.content[0] as any).text).toMatch(/Invalid regex/);
    expect(mocks.attach).not.toHaveBeenCalled();
  });
});

describe('chrome_network_mock rule lifecycle', () => {
  it('attaches and enables Fetch once, clamps numeric fields, and hides the body', async () => {
    const first = await addRule(102, { status: 999, delayMs: 999_999, body: '{"ok":true}' });
    const payload = body(first);
    expect(payload.success).toBe(true);
    expect(payload.rule.id).toMatch(/^mock_/);
    expect(payload.rule.status).toBe(599);
    expect(payload.rule.delayMs).toBe(60_000);
    expect(payload.rule.hasBody).toBe(true);
    expect(payload.rule.body).toBeUndefined();
    expect(payload.rule.bodyLength).toBe(11);
    expect(payload.total).toBe(1);

    expect(mocks.attach).toHaveBeenCalledTimes(1);
    expect(mocks.attach).toHaveBeenCalledWith(102, 'network-mock');
    expect(callsFor('Fetch.enable', 102)).toEqual([
      { patterns: [{ urlPattern: '*', requestStage: 'Request' }] },
    ]);

    await addRule(102, { urlContains: '/other/' });
    expect(mocks.attach).toHaveBeenCalledTimes(1);
    expect(callsFor('Fetch.enable', 102)).toHaveLength(1);
    expect(body(await networkMockTool.execute({ action: 'list', tabId: 102 })).rules).toHaveLength(
      2,
    );
  });

  it('removes a rule and stops intercepting when the last rule is gone', async () => {
    const added = body(await addRule(103, { urlContains: '/a/' }));
    const id = added.rule.id;

    const missing = await networkMockTool.execute({ action: 'remove', tabId: 103, id: 'nope' });
    expect(missing.isError).toBe(true);
    expect((missing.content[0] as any).text).toMatch(/not found/);

    const removed = body(await networkMockTool.execute({ action: 'remove', tabId: 103, id }));
    expect(removed).toMatchObject({ success: true, removed: id, remaining: 0 });
    expect(callsFor('Fetch.disable', 103)).toHaveLength(1);
    expect(mocks.detach).toHaveBeenCalledWith(103, 'network-mock');
  });

  it('clear disables the tab and drops its rules', async () => {
    await addRule(104);
    const cleared = body(await networkMockTool.execute({ action: 'clear', tabId: 104 }));
    expect(cleared).toMatchObject({ success: true, cleared: true });
    expect(callsFor('Fetch.disable', 104)).toHaveLength(1);
    expect(body(await networkMockTool.execute({ action: 'list', tabId: 104 })).rules).toEqual([]);
  });
});

describe('chrome_network_mock request interception', () => {
  it('continues requests that match no rule', async () => {
    await addRule(105, { urlContains: '/match/', method: 'GET' });
    mocks.sendCommand.mockClear();

    mocks.debuggerListener?.({ tabId: 105 }, 'Fetch.requestPaused', {
      requestId: 'r0',
      request: { url: 'https://example.com/nope', method: 'GET' },
    });

    expect(callParams('Fetch.continueRequest', 105)).toEqual({ requestId: 'r0' });
    expect(callsFor('Fetch.fulfillRequest', 105)).toHaveLength(0);
  });

  it('aborts matching requests when abort=true', async () => {
    await addRule(106, { urlContains: '/boom/', abort: true });
    mocks.sendCommand.mockClear();

    mocks.debuggerListener?.({ tabId: 106 }, 'Fetch.requestPaused', {
      requestId: 'r1',
      request: { url: 'https://example.com/boom/', method: 'GET' },
    });

    expect(callParams('Fetch.failRequest', 106)).toEqual({
      requestId: 'r1',
      errorReason: 'Aborted',
    });
  });

  it('fulfills with a guessed JSON content type and base64 body', async () => {
    await addRule(107, {
      urlContains: '/json/',
      status: 201,
      body: '{"hello":"world"}',
    });
    mocks.sendCommand.mockClear();

    mocks.debuggerListener?.({ tabId: 107 }, 'Fetch.requestPaused', {
      requestId: 'r2',
      request: { url: 'https://example.com/json/', method: 'GET' },
    });

    const fulfilled = callParams('Fetch.fulfillRequest', 107);
    expect(fulfilled.responseCode).toBe(201);
    expect(fulfilled.responseHeaders).toEqual([
      { name: 'Content-Type', value: 'application/json' },
    ]);
    expect(Buffer.from(fulfilled.body, 'base64').toString()).toBe('{"hello":"world"}');
  });

  it('honours explicit headers, regex and method matching', async () => {
    await addRule(108, {
      urlContains: '^https://api\\.example\\.com/v\\d+/',
      regex: true,
      method: 'POST',
      resourceType: 'XHR',
      headers: { 'content-type': 'application/x-test', 'x-extra': 7 },
      body: '<html></html>',
    });
    mocks.sendCommand.mockClear();

    mocks.debuggerListener?.({ tabId: 108 }, 'Fetch.requestPaused', {
      requestId: 'r3',
      request: { url: 'https://api.example.com/v2/items', method: 'POST' },
      resourceType: 'XHR',
    });

    const fulfilled = callParams('Fetch.fulfillRequest', 108);
    expect(fulfilled.responseHeaders).toEqual([
      { name: 'content-type', value: 'application/x-test' },
      { name: 'x-extra', value: '7' },
    ]);
    expect(Buffer.from(fulfilled.body, 'base64').toString()).toBe('<html></html>');
    expect(callsFor('Fetch.continueRequest', 108)).toHaveLength(0);

    // Wrong method is not fulfilled.
    mocks.sendCommand.mockClear();
    mocks.debuggerListener?.({ tabId: 108 }, 'Fetch.requestPaused', {
      requestId: 'r4',
      request: { url: 'https://api.example.com/v2/items', method: 'GET' },
      resourceType: 'XHR',
    });
    expect(callParams('Fetch.continueRequest', 108)).toEqual({ requestId: 'r4' });
    expect(callsFor('Fetch.fulfillRequest', 108)).toHaveLength(0);
  });

  it('never leaves a request hanging when fulfill fails', async () => {
    await addRule(109, { urlContains: '/fail/' });
    mocks.sendCommand.mockImplementation(async (_tabId, method) => {
      if (method === 'Fetch.fulfillRequest') throw new Error('detached');
      return {};
    });
    mocks.sendCommand.mockClear();

    mocks.debuggerListener?.({ tabId: 109 }, 'Fetch.requestPaused', {
      requestId: 'r5',
      request: { url: 'https://example.com/fail/', method: 'GET' },
    });
    await Promise.resolve();

    expect(callParams('Fetch.continueRequest', 109)).toEqual({ requestId: 'r5' });
    mocks.sendCommand.mockImplementation(async () => ({}));
  });

  it('ignores events from non-tab sources and unrelated CDP methods', async () => {
    mocks.sendCommand.mockClear();
    mocks.debuggerListener?.({}, 'Fetch.requestPaused', { requestId: 'x' });
    mocks.debuggerListener?.({ tabId: 110 }, 'Network.requestWillBeSent', {});
    expect(mocks.sendCommand).not.toHaveBeenCalled();
  });
});

describe('chrome_network_mock tab cleanup', () => {
  it('drops rules for a closed tab', async () => {
    await addRule(111);
    mocks.tabRemovedListener?.(111);

    const listed = body(await networkMockTool.execute({ action: 'list', tabId: 111 }));
    expect(listed.rules).toEqual([]);
  });
});
