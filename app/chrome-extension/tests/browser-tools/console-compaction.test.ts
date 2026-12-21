// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<(source: any, method: string, params?: any) => void>,
  events: [] as Array<{ method: string; params: any }>,
  bufferRead: null as any,
  bufferReadOptions: null as any,
  ops: [] as string[],
  clearReturn: { clearedMessages: 2, clearedExceptions: 1 } as any,
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async (tabId: number, method: string) => {
      if (method === 'Runtime.enable') {
        for (const event of mocks.events) {
          for (const listener of mocks.listeners) {
            listener({ tabId }, event.method, event.params);
          }
        }
      }
      return {};
    }),
  },
}));

vi.mock('../../entrypoints/background/tools/browser/console-buffer', () => ({
  consoleBuffer: {
    ensureStarted: vi.fn(async () => undefined),
    isCapturing: vi.fn(() => false),
    clear: vi.fn(() => {
      mocks.ops.push('clear');
      return mocks.clearReturn;
    }),
    read: vi.fn((_tabId: number, options: any) => {
      mocks.ops.push('read');
      mocks.bufferReadOptions = options;
      return mocks.bufferRead;
    }),
  },
}));

import { consoleTool } from '../../entrypoints/background/tools/browser/console';

function parse(result: any): any {
  return JSON.parse((result.content[0] as any).text);
}

/**
 * Run a snapshot capture with fake timers so the built-in 2s flush wait is
 * advanced deterministically.
 */
async function runSnapshot(args: Record<string, any>): Promise<any> {
  vi.useFakeTimers();
  try {
    const promise = consoleTool.execute({ tabId: 1, ...args });
    // Let the async chain reach the internal 2s wait before advancing.
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
    await vi.advanceTimersByTimeAsync(2500);
    return await promise;
  } finally {
    vi.useRealTimers();
  }
}

function consoleEvent(params: Record<string, any>) {
  return {
    method: 'Runtime.consoleAPICalled',
    params: {
      timestamp: 1000,
      type: 'log',
      args: [
        { type: 'string', value: 'hello' },
        { type: 'string', value: 'world' },
      ],
      stackTrace: {
        callFrames: [{ url: 'https://example.com/app.js', lineNumber: 7 }],
      },
      ...params,
    },
  };
}

function exceptionEvent(params: Record<string, any> = {}) {
  return {
    method: 'Runtime.exceptionThrown',
    params: {
      exceptionDetails: {
        text: 'boom',
        url: 'https://example.com/app.js',
        lineNumber: 12,
        columnNumber: 4,
        stackTrace: { callFrames: [{ url: 'https://example.com/app.js', lineNumber: 12 }] },
        ...params,
      },
    },
  };
}

beforeEach(() => {
  mocks.listeners.length = 0;
  mocks.events = [consoleEvent({}), exceptionEvent()];
  mocks.bufferRead = null;
  mocks.bufferReadOptions = null;
  mocks.ops.length = 0;

  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: true,
        url: 'https://example.com/',
        title: 'Example',
      })),
      query: vi.fn(async () => [
        { id: 1, windowId: 1, active: true, url: 'https://example.com/', title: 'Example' },
      ]),
    },
    debugger: {
      onEvent: {
        addListener: vi.fn((fn: (source: any, method: string, params?: any) => void) => {
          mocks.listeners.push(fn);
        }),
        removeListener: vi.fn((fn: (source: any, method: string, params?: any) => void) => {
          const idx = mocks.listeners.indexOf(fn);
          if (idx >= 0) mocks.listeners.splice(idx, 1);
        }),
      },
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: { id: 'test-extension-id' },
  };
});

describe('chrome_console snapshot compaction', () => {
  it('omits stackTrace and raw args by default, keeping argsSerialized and metadata', async () => {
    const payload = parse(await runSnapshot({}));

    expect(payload.success).toBe(true);
    expect(payload.messages).toHaveLength(1);
    const message = payload.messages[0];
    expect(message.text).toBe('hello world');
    expect(message.level).toBe('log');
    expect(message.source).toBe('console-api');
    expect(message.url).toBe('https://example.com/app.js');
    expect(message.lineNumber).toBe(7);
    expect(message.timestamp).toBe(1000);
    expect(message.args).toBeUndefined();
    expect(message.stackTrace).toBeUndefined();
    expect(message.argsSerialized).toEqual(['hello', 'world']);

    expect(payload.exceptions).toHaveLength(1);
    expect(payload.exceptions[0].text).toBe('boom');
    expect(payload.exceptions[0].stackTrace).toBeUndefined();
    expect(payload.messageCount).toBe(1);
    expect(payload.exceptionCount).toBe(1);
    expect(payload.messageLimitReached).toBe(false);
    expect(payload.droppedMessageCount).toBe(0);
    expect(payload.droppedExceptionCount).toBe(0);
  });

  it('restores raw args and stacks with includeRawArgs/includeStack', async () => {
    const payload = parse(await runSnapshot({ includeRawArgs: true, includeStack: true }));

    const message = payload.messages[0];
    expect(message.args).toEqual([
      { type: 'string', value: 'hello' },
      { type: 'string', value: 'world' },
    ]);
    expect(message.stackTrace).toBeDefined();
    expect(payload.exceptions[0].stackTrace).toBeDefined();
  });

  it('caps long message text and serialized args', async () => {
    const long = 'x'.repeat(20_000);
    mocks.events = [consoleEvent({ args: [{ type: 'string', value: long }] })];

    const payload = parse(await runSnapshot({}));

    const message = payload.messages[0];
    expect(message.text).toHaveLength(16_000);
    expect(message.truncated).toBe(true);
    expect(message.totalChars).toBe(20_000);
    expect(Array.isArray(message.argsSerialized)).toBe(true);
    expect((message.argsSerialized[0] as string).length).toBeLessThanOrEqual(4000);
    expect(message.argTruncated).toBe(true);
  });

  it('respects a custom maxTextChars value', async () => {
    const long = 'y'.repeat(500);
    mocks.events = [consoleEvent({ args: [{ type: 'string', value: long }] })];

    const payload = parse(await runSnapshot({ maxTextChars: 120 }));

    expect(payload.messages[0].text).toHaveLength(120);
    expect(payload.messages[0].totalChars).toBe(500);
    expect(payload.messages[0].truncated).toBe(true);
  });
});

describe('chrome_console buffer compaction', () => {
  function bufferPayload() {
    return {
      tabId: 1,
      tabUrl: 'https://example.com/',
      tabTitle: 'Example',
      captureStartTime: 1000,
      captureEndTime: 2000,
      totalDurationMs: 1000,
      messages: [
        {
          timestamp: 1500,
          level: 'error',
          text: 'z'.repeat(20_000),
          source: 'console-api',
          url: 'https://example.com/app.js',
          lineNumber: 9,
          stackTrace: { callFrames: [{ url: 'https://example.com/app.js', lineNumber: 9 }] },
          args: [{ type: 'string', value: 'arg-one' }],
        },
      ],
      exceptions: [
        {
          timestamp: 1600,
          text: 'buffer exception',
          url: 'https://example.com/app.js',
          lineNumber: 12,
          columnNumber: 4,
          stackTrace: { callFrames: [] },
        },
      ],
      totalBufferedMessages: 9,
      totalBufferedExceptions: 2,
      messageCount: 1,
      exceptionCount: 1,
      messageLimitReached: true,
      droppedMessageCount: 3,
      droppedExceptionCount: 1,
    };
  }

  it('applies the same projection and preserves counts in buffer mode', async () => {
    mocks.bufferRead = bufferPayload();

    const payload = parse(
      await consoleTool.execute({ tabId: 1, mode: 'buffer', clearAfterRead: true }),
    );

    expect(payload.success).toBe(true);
    expect(payload.messageCount).toBe(1);
    expect(payload.exceptionCount).toBe(1);
    expect(payload.messageLimitReached).toBe(true);
    expect(payload.droppedMessageCount).toBe(3);
    expect(payload.droppedExceptionCount).toBe(1);
    expect(payload.tabUrl).toBe('https://example.com/');
    expect(payload.tabTitle).toBe('Example');

    const message = payload.messages[0];
    expect(message.text).toHaveLength(16_000);
    expect(message.truncated).toBe(true);
    expect(message.totalChars).toBe(20_000);
    expect(message.args).toBeUndefined();
    expect(message.argsSerialized).toEqual([{ type: 'string', value: 'arg-one' }]);
    expect(message.stackTrace).toBeUndefined();
    expect(message.level).toBe('error');
    expect(message.source).toBe('console-api');
    expect(message.url).toBe('https://example.com/app.js');
    expect(message.lineNumber).toBe(9);
    expect(message.timestamp).toBe(1500);

    expect(payload.exceptions[0].text).toBe('buffer exception');
    expect(payload.exceptions[0].stackTrace).toBeUndefined();
  });

  it('restores raw args/stacks in buffer mode when opted in', async () => {
    mocks.bufferRead = bufferPayload();

    const payload = parse(
      await consoleTool.execute({
        tabId: 1,
        mode: 'buffer',
        includeRawArgs: true,
        includeStack: true,
      }),
    );

    expect(payload.messages[0].args).toEqual([{ type: 'string', value: 'arg-one' }]);
    expect(payload.messages[0].stackTrace).toBeDefined();
    expect(payload.exceptions[0].stackTrace).toBeDefined();
  });

  it('clearAfterRead clears after reading (read -> clear)', async () => {
    mocks.bufferRead = bufferPayload();

    await consoleTool.execute({ tabId: 1, mode: 'buffer', clearAfterRead: true });

    expect(mocks.ops).toEqual(['read', 'clear']);
  });

  it('clear=true clears before reading (clear -> read)', async () => {
    mocks.bufferRead = bufferPayload();

    await consoleTool.execute({ tabId: 1, mode: 'buffer', clear: true });

    expect(mocks.ops).toEqual(['clear', 'read']);
  });
});
