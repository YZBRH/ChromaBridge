// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const state = {
    paused: new Map<number, any>(),
    pauseEnded: new Set<(tabId: number) => void>(),
    sessionCleared: new Set<(tabId: number, reason: string) => void>(),
  };
  return {
    state,
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(),
    isPaused: vi.fn((tabId: number) => state.paused.has(tabId)),
    markPaused: vi.fn((tabId: number, registration: any = {}) => {
      state.paused.set(tabId, { tabId, pausedAt: 1000, ...registration });
    }),
    markResumed: vi.fn((tabId: number) => {
      const had = state.paused.has(tabId);
      state.paused.delete(tabId);
      if (had) for (const listener of state.pauseEnded) listener(tabId);
    }),
    getPauseInfo: vi.fn((tabId: number) => state.paused.get(tabId)),
    getPausedTabIds: vi.fn(() => Array.from(state.paused.keys())),
    getPauseTtlMs: vi.fn(() => 300000),
    onSessionCleared: vi.fn((listener: (tabId: number, reason: string) => void) => {
      state.sessionCleared.add(listener);
      return () => state.sessionCleared.delete(listener);
    }),
    onPauseEnded: vi.fn((listener: (tabId: number) => void) => {
      state.pauseEnded.add(listener);
      return () => state.pauseEnded.delete(listener);
    }),
    withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
    acquireKeepalive: vi.fn(() => vi.fn()),
    prepareFile: vi.fn(),
  };
});

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: mocks.attach,
    detach: mocks.detach,
    sendCommand: mocks.sendCommand,
    isPaused: mocks.isPaused,
    markPaused: mocks.markPaused,
    markResumed: mocks.markResumed,
    getPauseInfo: mocks.getPauseInfo,
    getPausedTabIds: mocks.getPausedTabIds,
    getPauseTtlMs: mocks.getPauseTtlMs,
    onSessionCleared: mocks.onSessionCleared,
    onPauseEnded: mocks.onPauseEnded,
    withSession: mocks.withSession,
  },
}));
vi.mock('@/entrypoints/background/keepalive-manager', () => ({
  acquireKeepalive: mocks.acquireKeepalive,
}));
vi.mock('@/entrypoints/background/native-host', () => ({
  callNativeFileOperation: mocks.prepareFile,
}));

import { debuggerHub } from '../../entrypoints/background/tools/browser/debugger/state';
import { MAX_SCRIPT_SOURCE_BYTES } from '../../entrypoints/background/tools/browser/debugger/script-registry';
import { debuggerBreakpointTool } from '../../entrypoints/background/tools/browser/debugger/breakpoint';
import { debuggerControlTool } from '../../entrypoints/background/tools/browser/debugger/control';
import { debuggerInspectTool } from '../../entrypoints/background/tools/browser/debugger/inspect';
import { debuggerScriptTool } from '../../entrypoints/background/tools/browser/debugger/script';
import {
  debuggerSaveScriptTool,
  sanitizeScriptFileName,
} from '../../entrypoints/background/tools/browser/debugger/save-script';

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

const SCRIPT_SOURCE = 'const x = 1;\nfunction foo() {\n  return x;\n}\n';

function installSendCommand(
  overrides: Record<string, (params: any, tabId: number, opts: any) => any> = {},
) {
  mocks.sendCommand.mockImplementation(
    async (tabId: number, method: string, params: any, opts: any) => {
      if (overrides[method]) return overrides[method](params, tabId, opts);
      switch (method) {
        case 'Debugger.enable':
          return { debuggerId: 'dbg-1' };
        case 'Debugger.setBreakpointByUrl':
          return {
            breakpointId: 'cdp-bp-1',
            locations: [{ scriptId: 's1', lineNumber: 3, columnNumber: 0 }],
          };
        case 'Debugger.setBreakpoint':
          return {
            breakpointId: 'cdp-bp-2',
            actualLocation: { scriptId: 's1', lineNumber: 5, columnNumber: 0 },
          };
        case 'Debugger.setBreakpointOnFunctionCall':
          return { breakpointId: 'cdp-bp-fn' };
        case 'Debugger.getScriptSource':
          return { scriptSource: SCRIPT_SOURCE };
        case 'Runtime.evaluate':
          return { result: { type: 'function', description: 'ƒ fn()', objectId: 'obj-fn' } };
        case 'Runtime.getProperties':
          return {
            result: [
              { name: 'x', value: { type: 'number', value: 1, description: '1' } },
              {
                name: 'foo',
                value: { type: 'function', description: 'ƒ foo()', objectId: 'obj-foo' },
              },
              { name: 'hidden', value: { type: 'string', value: 'z' } },
            ],
            internalProperties: [
              { name: '[[Prototype]]', value: { type: 'object', objectId: 'proto' } },
            ],
          };
        case 'Debugger.evaluateOnCallFrame':
          return { result: { type: 'number', value: 42, description: '42' } };
        case 'Runtime.awaitPromise':
          return { result: { type: 'string', value: 'done', description: 'done' } };
        case 'DOM.getDocument':
          return { root: { nodeId: 1 } };
        case 'DOM.querySelector':
          return { nodeId: 9 };
        default:
          return {};
      }
    },
  );
}

const pausedParams = {
  reason: 'breakpoint',
  hitBreakpoints: ['cdp-bp-1'],
  callFrames: [
    {
      callFrameId: 'cf-0',
      functionName: 'foo',
      url: 'https://a.test/app.js',
      location: { scriptId: 's1', lineNumber: 2, columnNumber: 2 },
      scopeChain: [
        {
          type: 'local',
          object: { type: 'object', className: 'Object', objectId: 'scope-obj-1' },
        },
        {
          type: 'closure',
          object: { type: 'object', className: 'Object', objectId: 'scope-obj-2' },
        },
      ],
      this: { type: 'undefined' },
    },
    {
      callFrameId: 'cf-1',
      functionName: 'main',
      url: 'https://a.test/app.js',
      location: { scriptId: 's1', lineNumber: 8, columnNumber: 0 },
      scopeChain: [],
    },
  ],
};

beforeEach(() => {
  debuggerHub.resetForTests();
  debuggerHub.setIdleTimeoutMs(60_000);
  mocks.state.paused.clear();
  mocks.sendCommand.mockReset();
  mocks.attach.mockClear();
  mocks.detach.mockClear();
  mocks.prepareFile.mockReset();
  mocks.acquireKeepalive.mockReset().mockImplementation(() => vi.fn());
  installSendCommand();
  (chrome.tabs.get as any).mockImplementation(async (id: number) => ({
    id,
    url: 'https://a.test/',
  }));
  (chrome.tabs.query as any).mockResolvedValue([{ id: 900, url: 'https://a.test/' }]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('chrome_debugger_breakpoint', () => {
  it('adds url breakpoints, lists them and removes by breakpointId', async () => {
    const added = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 201,
        type: 'url',
        url: 'https://a.test/app.js',
        lineNumber: 3,
        condition: 'x > 0',
      }),
    );
    expect(added.success).toBe(true);
    expect(added.breakpointIds).toEqual(['cdp-bp-1']);
    expect(mocks.attach).toHaveBeenCalledWith(201, 'debugger');
    const bpCall = mocks.sendCommand.mock.calls.find(
      ([, method]) => method === 'Debugger.setBreakpointByUrl',
    );
    expect(bpCall?.[2]).toEqual({
      url: 'https://a.test/app.js',
      lineNumber: 3,
      condition: 'x > 0',
    });
    expect(bpCall?.[3]).toMatchObject({ timeoutMs: expect.any(Number) });
    expect(added.breakpoint.locations[0]).toMatchObject({
      scriptId: 's1',
      lineNumber: 3,
      columnNumber: 0,
      line: 4,
      column: 1,
    });

    const listed = body(await debuggerBreakpointTool.execute({ action: 'list', tabId: 201 }));
    expect(listed.success).toBe(true);
    expect(listed.count).toBe(1);
    expect(listed.breakpoints[0]).toMatchObject({
      breakpointId: 'cdp-bp-1',
      type: 'url',
      url: 'https://a.test/app.js',
    });

    const removed = body(
      await debuggerBreakpointTool.execute({
        action: 'remove',
        tabId: 201,
        breakpointId: 'cdp-bp-1',
      }),
    );
    expect(removed.removed).toEqual(['cdp-bp-1']);
    expect(removed.remaining).toBe(0);
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      201,
      'Debugger.removeBreakpoint',
      { breakpointId: 'cdp-bp-1' },
      { timeoutMs: expect.any(Number) } as any,
    );
  });

  it('supports xhr, dom selector, event, exception and function breakpoints', async () => {
    const xhr = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 202,
        type: 'xhr',
        url: '/api/items',
      }),
    );
    expect(xhr.breakpoint.type).toBe('xhr');
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      202,
      'DOMDebugger.setXHRBreakpoint',
      { url: '/api/items' },
      expect.anything(),
    );
    const removedXhr = body(
      await debuggerBreakpointTool.execute({
        action: 'remove',
        tabId: 202,
        type: 'xhr',
      }),
    );
    expect(removedXhr.removed).toEqual([xhr.breakpointId]);
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      202,
      'DOMDebugger.removeXHRBreakpoint',
      { url: '/api/items' },
      expect.anything(),
    );

    const dom = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 202,
        type: 'dom',
        selector: '#app',
        mutationType: 'attribute-modified',
      }),
    );
    expect(dom.breakpoint).toMatchObject({ nodeId: 9, mutationType: 'attribute-modified' });
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      202,
      'DOMDebugger.setDOMBreakpoint',
      { nodeId: 9, type: 'attribute-modified' },
      expect.anything(),
    );

    const event = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 202,
        type: 'event',
        eventName: 'click',
        targetName: 'button',
      }),
    );
    expect(event.breakpoint.eventName).toBe('click');
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      202,
      'DOMDebugger.setEventListenerBreakpoint',
      { eventName: 'click', targetName: 'button' },
      expect.anything(),
    );

    const exception = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 202,
        type: 'exception',
        state: 'all',
      }),
    );
    expect(exception.breakpoint.exceptionState).toBe('all');
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      202,
      'Debugger.setPauseOnExceptions',
      { state: 'all' },
      expect.anything(),
    );
    await debuggerBreakpointTool.execute({
      action: 'remove',
      tabId: 202,
      type: 'exception',
    });
    expect(mocks.sendCommand).toHaveBeenLastCalledWith(
      202,
      'Debugger.setPauseOnExceptions',
      { state: 'none' },
      expect.anything(),
    );

    const fn = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 202,
        type: 'function',
        expression: 'window.fn',
        condition: 'arguments.length > 0',
      }),
    );
    expect(fn.breakpoint).toMatchObject({ kind: 'function', expression: 'window.fn' });
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      202,
      'Debugger.setBreakpointOnFunctionCall',
      { objectId: 'obj-fn', condition: 'arguments.length > 0' },
      expect.anything(),
    );
  });

  it('resolves type=script text via parsed script URLs and validates input', async () => {
    await debuggerHub.ensureEnabled(203);
    debuggerHub.handleDebuggerEvent({ tabId: 203 }, 'Debugger.scriptParsed', {
      scriptId: 's1',
      url: 'https://a.test/app.js',
      length: 100,
    });
    const scriptBp = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 203,
        type: 'script',
        text: 'app.js',
        lineNumber: 5,
      }),
    );
    expect(scriptBp.breakpoint.scriptId).toBe('s1');
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      203,
      'Debugger.setBreakpoint',
      { location: { scriptId: 's1', lineNumber: 5 } },
      expect.anything(),
    );

    const bad = await debuggerBreakpointTool.execute({
      action: 'add',
      tabId: 203,
      type: 'url',
      lineNumber: 1,
    });
    expect(bad.isError).toBe(true);
    expect((bad.content[0] as any).text).toMatch(/url or urlRegex/);

    const badAction = await debuggerBreakpointTool.execute({ action: 'nope' as any });
    expect(badAction.isError).toBe(true);
    expect((badAction.content[0] as any).text).toMatch(/action must be one of/);

    const badRemove = await debuggerBreakpointTool.execute({ action: 'remove', tabId: 203 });
    expect(badRemove.isError).toBe(true);
    expect((badRemove.content[0] as any).text).toMatch(/breakpointId, type, or all/);
  });
});

describe('chrome_debugger_control / inspect flow', () => {
  it('waits for a pause, returns a compact snapshot and inspects/evaluates frames', async () => {
    const waitPromise = debuggerControlTool.execute({
      action: 'wait',
      tabId: 301,
      timeoutMs: 5000,
    });
    // Let ensureEnabled resolve and the waiter register.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.attach).toHaveBeenCalledWith(301, 'debugger');
    debuggerHub.handleDebuggerEvent({ tabId: 301 }, 'Debugger.paused', pausedParams);
    const waited = body(await waitPromise);

    expect(waited).toMatchObject({
      success: true,
      tabId: 301,
      paused: true,
      reason: 'breakpoint',
      hitBreakpoints: ['cdp-bp-1'],
    });
    expect(waited.topFrame).toMatchObject({
      callFrameId: 'cf-0',
      functionName: 'foo',
      url: 'https://a.test/app.js',
      location: { lineNumber: 2, columnNumber: 2, line: 3, column: 3 },
    });
    expect(waited.callFrames).toHaveLength(2);
    expect(mocks.markPaused).toHaveBeenCalledWith(
      301,
      expect.objectContaining({ reason: 'breakpoint' }),
    );
    expect(mocks.acquireKeepalive).toHaveBeenCalledWith('debugger-wait:301');

    const status = body(await debuggerControlTool.execute({ action: 'status', tabId: 301 }));
    expect(status).toMatchObject({ success: true, paused: true, enabled: true, scriptCount: 0 });
    expect(status.snapshot.reason).toBe('breakpoint');

    const frames = body(await debuggerInspectTool.execute({ action: 'frames', tabId: 301 }));
    expect(frames.frameCount).toBe(2);
    expect(frames.frames[0]).toMatchObject({
      callFrameId: 'cf-0',
      functionName: 'foo',
      location: { line: 3, column: 3 },
      this: { type: 'undefined' },
    });
    expect(frames.frames[0].scopeChain).toHaveLength(2);

    const scopes = body(await debuggerInspectTool.execute({ action: 'scopes', tabId: 301 }));
    expect(scopes.callFrameId).toBe('cf-0');
    expect(scopes.scopes[0]).toMatchObject({
      scopeIndex: 0,
      type: 'local',
      object: { objectId: 'scope-obj-1' },
    });

    const props = body(
      await debuggerInspectTool.execute({
        action: 'scope_props',
        tabId: 301,
        scopeIndex: 0,
        offset: 1,
        limit: 1,
      }),
    );
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      301,
      'Runtime.getProperties',
      expect.objectContaining({ objectId: 'scope-obj-1', ownProperties: true }),
      { timeoutMs: expect.any(Number) },
    );
    expect(props).toMatchObject({ total: 3, offset: 1, limit: 1, hasMore: true });
    expect(props.properties).toHaveLength(1);
    expect(props.properties[0]).toMatchObject({ name: 'foo' });

    const evaluated = body(
      await debuggerInspectTool.execute({
        action: 'evaluate',
        tabId: 301,
        expression: 'x + 1',
        callFrameId: 'cf-1',
        returnByValue: true,
      }),
    );
    expect(evaluated).toMatchObject({
      success: true,
      callFrameId: 'cf-1',
      frameIndex: 1,
      result: { value: 42 },
    });
    const evalCall = mocks.sendCommand.mock.calls.find(
      ([, method]) => method === 'Debugger.evaluateOnCallFrame',
    );
    expect(evalCall?.[2]).toMatchObject({
      callFrameId: 'cf-1',
      expression: 'x + 1',
      returnByValue: true,
    });

    const badEval = await debuggerInspectTool.execute({
      action: 'evaluate',
      tabId: 301,
      expression: '  ',
    });
    expect(badEval.isError).toBe(true);
    expect((badEval.content[0] as any).text).toMatch(/expression is required/);
  });

  it('supports awaitPromise on paused frames via promise state inspection', async () => {
    await debuggerHub.ensureEnabled(302);
    debuggerHub.handleDebuggerEvent({ tabId: 302 }, 'Debugger.paused', pausedParams);
    installSendCommand({
      'Debugger.evaluateOnCallFrame': (params) => {
        expect(params.expression).toBe('fetchThing()');
        return { result: { type: 'object', subtype: 'promise', objectId: 'promise-1' } };
      },
      'Runtime.getProperties': (params) => {
        expect(params.objectId).toBe('promise-1');
        return {
          internalProperties: [
            { name: '[[PromiseState]]', value: { type: 'string', value: 'fulfilled' } },
            { name: '[[PromiseResult]]', value: { type: 'string', value: 'done' } },
          ],
        };
      },
    });
    const res = body(
      await debuggerInspectTool.execute({
        action: 'evaluate',
        tabId: 302,
        expression: 'fetchThing()',
        awaitPromise: true,
        returnByValue: true,
      }),
    );
    expect(res.result.value).toBe('done');
    expect(res.awaitPromiseState).toBe('fulfilled');

    installSendCommand({
      'Debugger.evaluateOnCallFrame': () => ({
        result: { type: 'object', subtype: 'promise', objectId: 'promise-2' },
      }),
      'Runtime.getProperties': () => ({
        internalProperties: [
          { name: '[[PromiseState]]', value: { type: 'string', value: 'pending' } },
          { name: '[[PromiseResult]]', value: { type: 'undefined' } },
        ],
      }),
    });
    const pending = body(
      await debuggerInspectTool.execute({
        action: 'evaluate',
        tabId: 302,
        expression: 'neverSettles()',
        awaitPromise: true,
      }),
    );
    expect(pending.awaitPromisePending).toBe(true);
    expect(pending.note).toMatch(/still pending/);
  });

  it('returns timeout for wait when no pause arrives and errors clearly when not paused', async () => {
    const timedOut = body(
      await debuggerControlTool.execute({ action: 'wait', tabId: 303, timeoutMs: 20 }),
    );
    expect(timedOut).toMatchObject({ success: true, paused: false, timedOut: true });
    const notPaused = await debuggerInspectTool.execute({ action: 'frames', tabId: 303 });
    expect(notPaused.isError).toBe(true);
    expect((notPaused.content[0] as any).text).toMatch(/not paused/i);
    const resume = await debuggerControlTool.execute({ action: 'resume', tabId: 303 });
    expect(resume.isError).toBe(true);
    expect((resume.content[0] as any).text).toMatch(/requires a paused page/);
  });

  it('resumes/stops and clears state, calling resume/disable/detach', async () => {
    await debuggerHub.ensureEnabled(304);
    await debuggerBreakpointTool.execute({
      action: 'add',
      tabId: 304,
      type: 'url',
      url: 'https://a.test/app.js',
      lineNumber: 1,
    });
    debuggerHub.handleDebuggerEvent({ tabId: 304 }, 'Debugger.paused', pausedParams);

    const resumeResult = body(await debuggerControlTool.execute({ action: 'resume', tabId: 304 }));
    expect(resumeResult.success).toBe(true);
    expect(mocks.sendCommand).toHaveBeenCalledWith(304, 'Debugger.resume', undefined, {
      timeoutMs: expect.any(Number),
    } as any);
    debuggerHub.handleDebuggerEvent({ tabId: 304 }, 'Debugger.resumed', {});
    const status = body(await debuggerControlTool.execute({ action: 'status', tabId: 304 }));
    expect(status.paused).toBe(false);

    debuggerHub.handleDebuggerEvent({ tabId: 304 }, 'Debugger.paused', pausedParams);
    const stopped = body(await debuggerControlTool.execute({ action: 'stop', tabId: 304 }));
    expect(stopped).toMatchObject({
      success: true,
      wasPaused: true,
      clearedBreakpoints: 1,
      detached: true,
    });
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      304,
      'Debugger.resume',
      undefined,
      expect.anything(),
    );
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      304,
      'Debugger.removeBreakpoint',
      { breakpointId: 'cdp-bp-1' },
      expect.anything(),
    );
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      304,
      'Debugger.disable',
      undefined,
      expect.anything(),
    );
    expect(mocks.detach).toHaveBeenCalledWith(304, 'debugger');
  });
});

describe('chrome_debugger_script and save_script', () => {
  async function seedScripts(tabId: number) {
    await debuggerHub.ensureEnabled(tabId);
    debuggerHub.handleDebuggerEvent({ tabId }, 'Debugger.scriptParsed', {
      scriptId: 's1',
      url: 'https://a.test/app.js',
      length: SCRIPT_SOURCE.length,
    });
    debuggerHub.handleDebuggerEvent({ tabId }, 'Debugger.scriptParsed', {
      scriptId: 's2',
      url: 'https://a.test/vendor.js',
      sourceMapURL: 'vendor.js.map',
      length: 50,
    });
  }

  it('lists, searches and gets script sources', async () => {
    const first = body(await debuggerScriptTool.execute({ action: 'list', tabId: 401 }));
    expect(first.success).toBe(true);
    expect(first.total).toBe(0);
    expect(mocks.attach).toHaveBeenCalledWith(401, 'debugger');

    await seedScripts(401);
    const listed = body(
      await debuggerScriptTool.execute({
        action: 'list',
        tabId: 401,
        urlContains: 'app',
      }),
    );
    expect(listed.total).toBe(1);
    expect(listed.scripts[0]).toMatchObject({
      scriptId: 's1',
      url: 'https://a.test/app.js',
      hasSourceMap: false,
    });

    const search = body(
      await debuggerScriptTool.execute({
        action: 'search',
        tabId: 401,
        query: 'x',
      }),
    );
    expect(search.success).toBe(true);
    expect(search.matches.length).toBeGreaterThan(0);
    expect(search.matches[0]).toMatchObject({
      scriptId: 's1',
      url: 'https://a.test/app.js',
      lineNumber: 0,
      columnNumber: 6,
      line: 1,
      column: 7,
    });

    const got = body(
      await debuggerScriptTool.execute({
        action: 'get',
        tabId: 401,
        scriptId: 's1',
        maxBytes: 1024,
      }),
    );
    expect(got.source).toBe(SCRIPT_SOURCE);
    expect(got.truncated).toBe(false);
    expect(got.totalLength).toBe(SCRIPT_SOURCE.length);

    const badSearch = await debuggerScriptTool.execute({
      action: 'search',
      tabId: 401,
      query: '(',
    });
    expect(badSearch.isError).toBe(true);
    expect((badSearch.content[0] as any).text).toMatch(/Debugger script failed/);

    const noTarget = await debuggerScriptTool.execute({ action: 'get', tabId: 401 });
    expect(noTarget.isError).toBe(true);
    expect((noTarget.content[0] as any).text).toMatch(/scriptId or url/);
  });

  it('saves scripts via the bridge file operation and falls back to downloads', async () => {
    await seedScripts(402);
    mocks.prepareFile.mockResolvedValueOnce({
      success: true,
      filePath: '/tmp/chrome-mcp-uploads/req-x/app.js',
      fileName: 'app.js',
    });
    const saved = body(
      await debuggerSaveScriptTool.execute({
        scriptId: 's1',
        tabId: 402,
        format: true,
        fileName: '../evil/app.js',
      }),
    );
    expect(saved).toMatchObject({
      success: true,
      saved: true,
      backend: 'bridge',
      fileName: 'app.js',
      formatted: true,
      scriptId: 's1',
    });
    expect(mocks.prepareFile).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'prepareFile',
        fileName: 'app.js',
        base64Data: expect.any(String),
      }),
      60000,
    );
    const base64 = mocks.prepareFile.mock.calls[0][0].base64Data;
    expect(Buffer.from(base64, 'base64').toString('utf8')).toContain('function foo() {');

    const download = vi.fn(async () => 777);
    const search = vi.fn(async () => [{ filename: '/home/u/Downloads/app.js' }]);
    (chrome as any).downloads = { download, search };
    mocks.prepareFile.mockResolvedValueOnce({ success: false, error: 'Bridge is not connected' });
    const downloaded = body(await debuggerSaveScriptTool.execute({ tabId: 402, url: 'app.js' }));
    expect(downloaded).toMatchObject({
      success: true,
      saved: true,
      backend: 'downloads',
      downloadId: 777,
      fullPath: '/home/u/Downloads/app.js',
    });
    expect(download).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: expect.stringMatching(/^app\.js_\d{4}.*\.js$/),
        saveAs: false,
      }),
    );

    delete (chrome as any).downloads;
    mocks.prepareFile.mockResolvedValueOnce({ success: false, error: 'offline' });
    const failed = await debuggerSaveScriptTool.execute({ tabId: 402, scriptId: 's1' });
    expect(failed.isError).toBe(true);
    expect((failed.content[0] as any).text).toMatch(/Failed to save script/);
  });

  it('sanitizes file names to a safe basename with a .js extension', () => {
    expect(sanitizeScriptFileName('../../etc/passwd', undefined, 's1')).toBe('passwd.js');
    expect(sanitizeScriptFileName('a b:c.js', 'https://x/y.js', 's1')).toBe('a_b_c.js');
    expect(sanitizeScriptFileName(undefined, 'https://a.test/static/app.min.js?v=2', 's1')).toMatch(
      /^app\.min\.js_\d{4}.*\.js$/,
    );
    expect(sanitizeScriptFileName(undefined, undefined, '42')).toMatch(/^script-42_\d{4}.*\.js$/);
  });
});

describe('debugger idle auto-disable', () => {
  it('disables Debugger and detaches after the idle timeout unless paused', async () => {
    vi.useFakeTimers();
    debuggerHub.setIdleTimeoutMs(1000);
    await debuggerHub.ensureEnabled(501);
    expect(mocks.attach).toHaveBeenCalledWith(501, 'debugger');

    // Paused tabs are exempt from idle teardown.
    debuggerHub.handleDebuggerEvent({ tabId: 501 }, 'Debugger.paused', pausedParams);
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.sendCommand).not.toHaveBeenCalledWith(
      501,
      'Debugger.disable',
      undefined,
      expect.anything(),
    );

    debuggerHub.handleDebuggerEvent({ tabId: 501 }, 'Debugger.resumed', {});
    await vi.advanceTimersByTimeAsync(1500);
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      501,
      'Debugger.disable',
      undefined,
      expect.anything(),
    );
    expect(mocks.detach).toHaveBeenCalledWith(501, 'debugger');
    expect(debuggerHub.getState(501)).toBeUndefined();
  });
});

describe('debugger snapshot url resolution', () => {
  it('fills missing call frame urls from parsed script metadata', async () => {
    await debuggerHub.ensureEnabled(601);
    debuggerHub.handleDebuggerEvent({ tabId: 601 }, 'Debugger.scriptParsed', {
      scriptId: 's1',
      url: 'https://a.test/app.js',
    });
    debuggerHub.handleDebuggerEvent({ tabId: 601 }, 'Debugger.paused', {
      ...pausedParams,
      callFrames: [
        {
          ...pausedParams.callFrames[0],
          url: '',
        },
      ],
    });
    const status = body(await debuggerControlTool.execute({ action: 'status', tabId: 601 }));
    expect(status.snapshot.topFrame).toMatchObject({
      url: 'https://a.test/app.js',
      functionName: 'foo',
    });
    const frames = body(await debuggerInspectTool.execute({ action: 'frames', tabId: 601 }));
    expect(frames.frames[0].url).toBe('https://a.test/app.js');
  });
});

describe('debugger control owner safety', () => {
  it('does not detach or double-detach when stop runs without hub ownership', async () => {
    mocks.detach.mockClear();
    const idle = await debuggerControlTool.execute({ action: 'stop', tabId: 310 });
    expect(idle.isError).toBeFalsy();
    expect(body(idle).detached).toBe(false);
    expect(mocks.detach).not.toHaveBeenCalled();

    await debuggerHub.ensureEnabled(311);
    const first = body(await debuggerControlTool.execute({ action: 'stop', tabId: 311 }));
    expect(first.success).toBe(true);
    expect(first.detached).toBe(true);
    expect(mocks.detach).toHaveBeenCalledTimes(1);
    expect(mocks.detach).toHaveBeenLastCalledWith(311, 'debugger');

    const second = body(await debuggerControlTool.execute({ action: 'stop', tabId: 311 }));
    expect(second.success).toBe(true);
    expect(second.detached).toBe(false);
    expect(mocks.detach).toHaveBeenCalledTimes(1);
  });
});

describe('debugger inspect frame windowing', () => {
  it('applies limit and offset to inspect frames', async () => {
    await debuggerHub.ensureEnabled(320);
    debuggerHub.handleDebuggerEvent({ tabId: 320 }, 'Debugger.paused', pausedParams);
    const page = body(
      await debuggerInspectTool.execute({ action: 'frames', tabId: 320, offset: 1, limit: 1 }),
    );
    expect(page.frameCount).toBe(2);
    expect(page.offset).toBe(1);
    expect(page.limit).toBe(1);
    expect(page.frames).toHaveLength(1);
    expect(page.frames[0]).toMatchObject({ index: 1, callFrameId: 'cf-1' });
    expect(page.truncated).toBeUndefined();

    const first = body(
      await debuggerInspectTool.execute({ action: 'frames', tabId: 320, limit: 1 }),
    );
    expect(first.frames).toHaveLength(1);
    expect(first.frames[0]).toMatchObject({ index: 0, callFrameId: 'cf-0' });
    expect(first.truncated).toBe(true);
  });
});

describe('debugger breakpoint deduplication and failure handling', () => {
  it('keeps local breakpoint records when CDP removal fails', async () => {
    await debuggerHub.ensureEnabled(330);
    const added = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 330,
        type: 'url',
        url: 'https://a.test/fail.js',
        lineNumber: 1,
      }),
    );
    installSendCommand({
      'Debugger.removeBreakpoint': () => {
        throw new Error('cdp unavailable');
      },
    });
    const removed = body(
      await debuggerBreakpointTool.execute({
        action: 'remove',
        tabId: 330,
        breakpointId: added.breakpointId,
      }),
    );
    expect(removed.removed).toEqual([]);
    expect(removed.failed).toHaveLength(1);
    expect(removed.failed[0].error).toContain('cdp unavailable');
    expect(removed.remaining).toBe(1);
    const listed = body(await debuggerBreakpointTool.execute({ action: 'list', tabId: 330 }));
    expect(listed.count).toBe(1);

    installSendCommand();
    const retried = body(
      await debuggerBreakpointTool.execute({
        action: 'remove',
        tabId: 330,
        breakpointId: added.breakpointId,
      }),
    );
    expect(retried.removed).toEqual([added.breakpointId]);
    expect(retried.remaining).toBe(0);
  });

  it('deduplicates local rules and replays a shared rule when one record is removed', async () => {
    await debuggerHub.ensureEnabled(331);
    const xhr1 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'xhr',
        url: '/api/items',
      }),
    );
    const xhr2 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'xhr',
        url: '/api/items',
      }),
    );
    expect(xhr2.breakpointId).toBe(xhr1.breakpointId);
    expect(
      mocks.sendCommand.mock.calls.filter(
        ([, method]) => method === 'DOMDebugger.setXHRBreakpoint',
      ),
    ).toHaveLength(1);

    const event1 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'event',
        eventName: 'click',
      }),
    );
    const event2 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'event',
        eventName: 'click',
      }),
    );
    expect(event2.breakpointId).toBe(event1.breakpointId);

    const dom1 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'dom',
        nodeId: 9,
        mutationType: 'attribute-modified',
      }),
    );
    const dom2 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'dom',
        nodeId: 9,
        mutationType: 'attribute-modified',
      }),
    );
    expect(dom2.breakpointId).toBe(dom1.breakpointId);

    const fn1 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'function',
        expression: 'window.fn',
        condition: 'x',
      }),
    );
    const fn2 = body(
      await debuggerBreakpointTool.execute({
        action: 'add',
        tabId: 331,
        type: 'function',
        expression: 'window.fn',
        condition: 'x',
      }),
    );
    expect(fn2.breakpointId).toBe(fn1.breakpointId);
    expect(
      mocks.sendCommand.mock.calls.filter(([, method]) => method === 'Runtime.evaluate'),
    ).toHaveLength(1);

    // Simulate a legacy duplicate local record sharing the same XHR CDP rule.
    const state = (debuggerHub.getState(331) as any).breakpoints as Map<string, any>;
    const existing = state.get(xhr1.breakpointId);
    state.set('xhr:legacy-dup', { ...existing, breakpointId: 'xhr:legacy-dup' });
    mocks.sendCommand.mockClear();
    const removed = body(
      await debuggerBreakpointTool.execute({
        action: 'remove',
        tabId: 331,
        breakpointId: xhr1.breakpointId,
      }),
    );
    expect(removed.removed).toContain(xhr1.breakpointId);
    expect(removed.remaining).toBe(4);
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      331,
      'DOMDebugger.removeXHRBreakpoint',
      { url: '/api/items' },
      expect.anything(),
    );
    expect(mocks.sendCommand).toHaveBeenCalledWith(
      331,
      'DOMDebugger.setXHRBreakpoint',
      { url: '/api/items' },
      expect.anything(),
    );
    const listed = body(await debuggerBreakpointTool.execute({ action: 'list', tabId: 331 }));
    expect(listed.breakpoints.some((item: any) => item.breakpointId === 'xhr:legacy-dup')).toBe(
      true,
    );
  });
});

describe('debugger evaluate awaitPromise and source size limits', () => {
  it('does not mark plain objects as pending when awaitPromise=true', async () => {
    await debuggerHub.ensureEnabled(340);
    debuggerHub.handleDebuggerEvent({ tabId: 340 }, 'Debugger.paused', pausedParams);
    installSendCommand({
      'Debugger.evaluateOnCallFrame': () => ({
        result: { type: 'object', className: 'Object', description: 'Object', objectId: 'plain-1' },
      }),
      'Runtime.getProperties': () => ({
        result: [{ name: 'a', value: { type: 'number', value: 1 } }],
        internalProperties: [],
      }),
    });
    const res = body(
      await debuggerInspectTool.execute({
        action: 'evaluate',
        tabId: 340,
        expression: '({a:1})',
        awaitPromise: true,
      }),
    );
    expect(res.awaitPromisePending).toBeUndefined();
    expect(res.note).toBeUndefined();
    expect(res.awaitPromiseState).toBeUndefined();
    expect(res.result).toMatchObject({
      type: 'object',
      className: 'Object',
      objectId: 'plain-1',
    });
  });

  it('refuses scripts over the source size cap before fetching them', async () => {
    await debuggerHub.ensureEnabled(341);
    debuggerHub.handleDebuggerEvent({ tabId: 341 }, 'Debugger.scriptParsed', {
      scriptId: 'huge',
      url: 'https://a.test/huge.js',
      length: MAX_SCRIPT_SOURCE_BYTES + 1,
    });
    mocks.sendCommand.mockClear();

    const got = await debuggerScriptTool.execute({ action: 'get', tabId: 341, scriptId: 'huge' });
    expect(got.isError).toBe(true);
    expect((got.content[0] as any).text).toMatch(/source limit/);

    const saved = await debuggerSaveScriptTool.execute({ scriptId: 'huge', tabId: 341 });
    expect(saved.isError).toBe(true);
    expect((saved.content[0] as any).text).toMatch(/source limit/);
    expect(
      mocks.sendCommand.mock.calls.some(([, method]) => method === 'Debugger.getScriptSource'),
    ).toBe(false);
  });
});
