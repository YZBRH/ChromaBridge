// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const keepalive = vi.hoisted(() => ({ acquire: vi.fn() }));

vi.mock('@/entrypoints/background/keepalive-manager', () => ({
  acquireKeepalive: keepalive.acquire,
}));
vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async () => ({})),
    withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
  },
}));
vi.mock('../../entrypoints/background/native-host', () => ({
  callNativeFileOperation: vi.fn(),
}));

import { networkCaptureTool } from '../../entrypoints/background/tools/browser/network-capture';
import {
  networkCaptureStartTool,
  networkCaptureStopTool,
} from '../../entrypoints/background/tools/browser/network-capture-web-request';
import {
  networkDebuggerStartTool,
  networkDebuggerStopTool,
} from '../../entrypoints/background/tools/browser/network-capture-debugger';
import {
  MAX_STORED_CAPTURES,
  clearCompletedCaptures,
  getCompletedCapture,
  rememberCompletedCapture,
} from '../../entrypoints/background/tools/browser/network-capture-store';

function json(result: any): any {
  return JSON.parse(result.content[0].text);
}

const sampleRequest = {
  requestId: 'r1',
  url: 'https://api.example.com/items',
  method: 'GET',
  type: 'Fetch',
  status: 'complete',
  requestTime: 100,
  responseTime: 150,
  responseHeaders: { 'content-type': 'application/json' },
  responseBody: '{"ok":true}',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-02-01T00:00:00Z'));
  clearCompletedCaptures();
  networkCaptureStartTool.captureData.clear();
  (networkDebuggerStartTool as any).captureData.clear();
  keepalive.acquire.mockReset().mockImplementation(() => vi.fn());
  (chrome.tabs.get as any).mockImplementation(async (id: number) => ({
    id,
    url: 'https://example.com/',
    title: 'Example',
  }));
  (chrome.tabs.query as any).mockResolvedValue([]);
  const wr = chrome.webRequest as any;
  for (const event of [
    'onBeforeRequest',
    'onSendHeaders',
    'onHeadersReceived',
    'onCompleted',
    'onErrorOccurred',
  ]) {
    if (!wr[event]) {
      wr[event] = { addListener: vi.fn(), removeListener: vi.fn() };
    }
  }
});

afterEach(() => {
  vi.useRealTimers();
});

async function seedWebRequest(tabId: number, options: Record<string, number>) {
  await (networkCaptureStartTool as any).startCaptureForTab(tabId, {
    maxCaptureTime: options.maxCaptureTime ?? 0,
    inactivityTimeout: options.inactivityTimeout ?? 0,
    includeStatic: false,
  });
  const info = (networkCaptureStartTool as any).captureData.get(tabId);
  info.requests.r1 = { ...sampleRequest };
}

async function seedDebugger(tabId: number, options: Record<string, number>) {
  await (networkDebuggerStartTool as any).startCaptureForTab(tabId, {
    maxCaptureTime: options.maxCaptureTime ?? 0,
    inactivityTimeout: options.inactivityTimeout ?? 0,
    includeStatic: false,
  });
  const info = (networkDebuggerStartTool as any).captureData.get(tabId);
  info.requests.r1 = { ...sampleRequest };
}

describe('network capture auto-stop persistence', () => {
  it('webRequest max-capture-time auto-stop returns the capture on a later stop and export_har', async () => {
    await seedWebRequest(501, { maxCaptureTime: 1000 });

    await vi.advanceTimersByTimeAsync(1200);
    expect(networkCaptureStartTool.captureData.has(501)).toBe(false);

    const stopResult = await networkCaptureStopTool.execute({ tabId: 501 } as any);
    expect(stopResult.isError).toBeFalsy();
    const stopPayload = json(stopResult);
    expect(stopPayload.success).toBe(true);
    expect(stopPayload.stoppedBy).toBe('max_capture_time');
    expect(stopPayload.autoStopped).toBe(true);
    expect(stopPayload.completed).toBe(true);
    expect(stopPayload.requests).toHaveLength(1);
    expect(stopPayload.requests[0].url).toBe('https://api.example.com/items');

    const unifiedStop = await networkCaptureTool.execute({ action: 'stop', tabId: 501 });
    expect(unifiedStop.isError).toBeFalsy();
    const unifiedPayload = json(unifiedStop);
    expect(unifiedPayload.stoppedBy).toBe('max_capture_time');
    expect(unifiedPayload.backend).toBe('webRequest');
    expect(unifiedPayload.requests).toHaveLength(1);

    const har = await networkCaptureTool.execute({ action: 'export_har', tabId: 501 });
    expect(har.isError).toBeFalsy();
    const harPayload = json(har);
    expect(harPayload.entries).toBe(1);
    expect(harPayload.stoppedBy).toBe('max_capture_time');
    expect(harPayload.autoStopped).toBe(true);
  });

  it('webRequest inactivity auto-stop records the inactivity reason', async () => {
    await seedWebRequest(502, { inactivityTimeout: 1000 });

    await vi.advanceTimersByTimeAsync(1200);
    expect(networkCaptureStartTool.captureData.has(502)).toBe(false);

    const result = await networkCaptureTool.execute({ action: 'stop' });
    expect(result.isError).toBeFalsy();
    const payload = json(result);
    expect(payload.stoppedBy).toBe('inactivity_timeout');
    expect(payload.autoStopped).toBe(true);
    expect(payload.requests).toHaveLength(1);
    expect(payload.backend).toBe('webRequest');
  });

  it('debugger max-capture-time auto-stop returns the capture on a later stop and export_har', async () => {
    await seedDebugger(601, { maxCaptureTime: 1000 });

    await vi.advanceTimersByTimeAsync(1200);
    expect((networkDebuggerStartTool as any).captureData.has(601)).toBe(false);

    const stopResult = await networkDebuggerStopTool.execute({ tabId: 601 } as any);
    expect(stopResult.isError).toBeFalsy();
    const stopPayload = json(stopResult);
    expect(stopPayload.success).toBe(true);
    expect(stopPayload.stoppedBy).toBe('max_capture_time');
    expect(stopPayload.autoStopped).toBe(true);
    expect(stopPayload.requests).toHaveLength(1);

    const unifiedStop = await networkCaptureTool.execute({ action: 'stop', tabId: 601 });
    expect(unifiedStop.isError).toBeFalsy();
    const unifiedPayload = json(unifiedStop);
    expect(unifiedPayload.stoppedBy).toBe('max_capture_time');
    expect(unifiedPayload.backend).toBe('debugger');
    expect(unifiedPayload.requests).toHaveLength(1);

    const har = await networkCaptureTool.execute({ action: 'export_har', tabId: 601 });
    expect(har.isError).toBeFalsy();
    const harPayload = json(har);
    expect(harPayload.entries).toBe(1);
    expect(harPayload.stoppedBy).toBe('max_capture_time');
  });

  it('debugger inactivity auto-stop records the inactivity reason', async () => {
    await seedDebugger(602, { inactivityTimeout: 1000 });

    await vi.advanceTimersByTimeAsync(1200);
    expect((networkDebuggerStartTool as any).captureData.has(602)).toBe(false);

    const result = await networkCaptureTool.execute({ action: 'stop' });
    expect(result.isError).toBeFalsy();
    const payload = json(result);
    expect(payload.stoppedBy).toBe('inactivity_timeout');
    expect(payload.autoStopped).toBe(true);
    expect(payload.requests).toHaveLength(1);
    expect(payload.backend).toBe('debugger');
  });

  it('keeps the completed-capture store bounded by evicting the oldest tab', () => {
    for (let i = 1; i <= MAX_STORED_CAPTURES + 3; i += 1) {
      rememberCompletedCapture(i, {
        tabUrl: `https://example.com/${i}`,
        requests: [],
        stoppedBy: 'user_request',
      });
    }
    expect(getCompletedCapture(1)).toBeUndefined();
    expect(getCompletedCapture(2)).toBeUndefined();
    expect(getCompletedCapture(3)).toBeUndefined();
    expect(getCompletedCapture(MAX_STORED_CAPTURES + 3)?.tabUrl).toBe(
      `https://example.com/${MAX_STORED_CAPTURES + 3}`,
    );
  });
});
