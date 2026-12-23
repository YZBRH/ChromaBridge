// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(),
  assertNotPaused: vi.fn(),
  applyFocus: vi.fn(async () => false),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    sendCommand: mocks.sendCommand,
    assertNotPaused: mocks.assertNotPaused,
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
  },
}));

vi.mock('../../entrypoints/background/focus-policy', () => ({
  applyFocus: mocks.applyFocus,
}));

import { ExecutionWorld } from '@/common/constants';
import {
  injectScriptTool,
  sendCommandToInjectScriptTool,
} from '../../entrypoints/background/tools/browser/inject-script';

let chromeMock: any;
let executeScript: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mocks.sendCommand.mockReset();
  mocks.assertNotPaused.mockReset();
  mocks.applyFocus.mockClear();
  executeScript = vi.fn().mockResolvedValue([{ result: true }]);
  chromeMock = {
    tabs: {
      get: vi.fn(async (id: number) => ({ id, windowId: 1, url: 'https://example.com/' })),
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn().mockResolvedValue({ success: true }),
      onRemoved: { addListener: vi.fn() },
    },
    scripting: { executeScript },
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn() },
      onChanged: { addListener: vi.fn() },
    },
    runtime: {
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
  (globalThis as any).chrome = chromeMock;
});

function payload(result: any): any {
  return JSON.parse(result.content[0].text);
}

describe('chrome_inject_script CSP fallback', () => {
  it('falls back to CDP Runtime.evaluate in MAIN when new Function is CSP-blocked', async () => {
    executeScript.mockImplementation(async (options: any) => {
      if (options.files) return [{ result: true }];
      if (options.world === 'MAIN') {
        throw new Error('EvalError: Refused to evaluate a string as JavaScript');
      }
      return [{ result: true }];
    });
    mocks.sendCommand.mockImplementation(async (_tabId: number, method: string) => {
      if (method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
      return {};
    });

    const result = await injectScriptTool.execute({
      tabId: 101,
      type: ExecutionWorld.MAIN,
      jsScript: 'window.__cspFallback = 1;',
    });

    expect(result.isError).toBe(false);
    expect(payload(result).injected).toBe(true);
    expect(executeScript).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { tabId: 101 },
        files: ['inject-scripts/inject-bridge.js'],
        world: 'ISOLATED',
      }),
    );
    expect(mocks.assertNotPaused).toHaveBeenCalledWith(101, 'chrome_inject_script');
    expect(mocks.sendCommand).toHaveBeenCalledWith(101, 'Runtime.evaluate', {
      expression: expect.stringContaining('window.__cspFallback = 1;'),
    });
  });

  it('uses an isolated world context when ISOLATED injection is blocked', async () => {
    executeScript.mockRejectedValue(new Error('EvalError: script-src self'));
    mocks.sendCommand.mockImplementation(async (_tabId: number, method: string) => {
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 11 };
      if (method === 'Runtime.evaluate') return { result: { type: 'undefined' } };
      return {};
    });

    const result = await injectScriptTool.execute({
      tabId: 102,
      type: ExecutionWorld.ISOLATED,
      jsScript: 'window.__iso = 2;',
    });

    expect(result.isError).toBe(false);
    expect(payload(result).injected).toBe(true);
    expect(mocks.sendCommand).toHaveBeenCalledWith(102, 'Page.createIsolatedWorld', {
      frameId: 0,
      worldName: 'chromabridge-inject-script',
      grantUniveralAccess: false,
    });
    expect(mocks.sendCommand).toHaveBeenCalledWith(102, 'Runtime.evaluate', {
      expression: expect.stringContaining('window.__iso = 2;'),
      contextId: 11,
    });
  });

  it('reports both scripting and CDP failures', async () => {
    executeScript.mockImplementation(async (options: any) => {
      if (options.files) return [{ result: true }];
      throw new Error('EvalError: CSP blocked');
    });
    mocks.sendCommand.mockRejectedValue(new Error('Cannot attach debugger'));

    const result = await injectScriptTool.execute({
      tabId: 103,
      type: ExecutionWorld.MAIN,
      jsScript: 'window.__x = 3;',
    });

    expect(result.isError).toBe(true);
    const text = (result.content[0] as any).text as string;
    expect(text).toContain('CSP blocked');
    expect(text).toContain('CDP fallback also failed');
    expect(text).toContain('Cannot attach debugger');
  });

  it('respects the debugger pause gate in the CDP fallback', async () => {
    executeScript.mockImplementation(async (options: any) => {
      if (options.files) return [{ result: true }];
      throw new Error('EvalError: CSP blocked');
    });
    mocks.assertNotPaused.mockImplementation(() => {
      throw new Error('Page is paused at a debugger breakpoint on tab 104');
    });

    const result = await injectScriptTool.execute({
      tabId: 104,
      type: ExecutionWorld.MAIN,
      jsScript: 'window.__x = 4;',
    });

    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('Page is paused at a debugger breakpoint');
    expect(mocks.sendCommand).not.toHaveBeenCalled();
  });
});

describe('chrome_send_command_to_inject_script active tab resolution', () => {
  it('queries the current window first instead of any active tab', async () => {
    await injectScriptTool.execute({ tabId: 5, type: ExecutionWorld.ISOLATED, jsScript: 'void 0' });
    chromeMock.tabs.query.mockImplementation(async (query: any) => {
      if (query.currentWindow) return [{ id: 5 }];
      return [{ id: 999 }];
    });

    const result = await sendCommandToInjectScriptTool.execute({
      eventName: 'myEvent',
      payload: 'hello',
    });

    expect(result.isError).toBe(false);
    expect(chromeMock.tabs.query).toHaveBeenCalledWith({ active: true, currentWindow: true });
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(5, {
      action: 'myEvent',
      payload: 'hello',
      targetWorld: 'ISOLATED',
    });
  });

  it('falls back to the last focused window when currentWindow has no active tab', async () => {
    await injectScriptTool.execute({ tabId: 6, type: ExecutionWorld.ISOLATED, jsScript: 'void 0' });
    chromeMock.tabs.query.mockImplementation(async (query: any) => {
      if (query.currentWindow) return [];
      if (query.lastFocusedWindow) return [{ id: 6 }];
      return [{ id: 999 }];
    });

    const result = await sendCommandToInjectScriptTool.execute({ eventName: 'evt' });

    expect(result.isError).toBe(false);
    expect(chromeMock.tabs.query).toHaveBeenCalledWith({ active: true, currentWindow: true });
    expect(chromeMock.tabs.query).toHaveBeenCalledWith({
      active: true,
      lastFocusedWindow: true,
    });
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(6, {
      action: 'evt',
      payload: undefined,
      targetWorld: 'ISOLATED',
    });
  });
});
