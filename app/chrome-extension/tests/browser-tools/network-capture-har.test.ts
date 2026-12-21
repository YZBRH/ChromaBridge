// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const keepalive = vi.hoisted(() => ({
  acquire: vi.fn(),
}));

const native = vi.hoisted(() => ({
  callNativeFileOperation: vi.fn(),
}));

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
  callNativeFileOperation: native.callNativeFileOperation,
}));

import { networkCaptureTool } from '../../entrypoints/background/tools/browser/network-capture';
import { networkCaptureStartTool } from '../../entrypoints/background/tools/browser/network-capture-web-request';
import { networkCaptureStopTool } from '../../entrypoints/background/tools/browser/network-capture-web-request';
import { networkDebuggerStartTool } from '../../entrypoints/background/tools/browser/network-capture-debugger';
import { MAX_HAR_BYTES, WORKBENCH_HISTORY_KEY } from '../../common/toolkit/har';

const START = Date.UTC(2026, 1, 3, 4, 5, 6);

function json(result: any): any {
  return JSON.parse(result.content[0].text);
}

function harDocument(overrides: Record<string, any> = {}) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'test', version: '1' },
      entries: [
        {
          startedDateTime: new Date(START).toISOString(),
          time: 12,
          request: {
            method: 'GET',
            url: 'https://api.example.com/x?token=query-secret',
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers: [
              { name: 'Authorization', value: 'Bearer header-secret' },
              { name: 'Cookie', value: 'sid=cookie-secret' },
            ],
            queryString: [],
            headersSize: -1,
            bodySize: 0,
          },
          response: {
            status: 200,
            statusText: 'OK',
            httpVersion: 'HTTP/1.1',
            cookies: [],
            headers: [],
            content: { size: 0, mimeType: 'application/json' },
            redirectURL: '',
            headersSize: -1,
            bodySize: 0,
          },
          cache: {},
          timings: { send: 0, wait: 12, receive: 0 },
          ...overrides,
        },
      ],
    },
  };
}

function seedCapture(tabId: number, requests: any[]): void {
  networkCaptureStartTool.captureData.set(tabId, {
    tabId,
    tabUrl: 'https://example.com/',
    tabTitle: 'Example',
    startTime: START,
    requests: {},
    maxCaptureTime: 0,
    inactivityTimeout: 0,
    includeStatic: false,
  } as any);
  vi.spyOn(networkCaptureStopTool, 'execute').mockImplementation(async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          success: true,
          tabId,
          tabUrl: 'https://example.com/',
          tabTitle: 'Example',
          requestCount: requests.length,
          requests,
          commonRequestHeaders: { 'User-Agent': 'vitest' },
          commonResponseHeaders: { Server: 'test' },
          captureStartTime: START,
          captureEndTime: START + 100,
        }),
      },
    ],
    isError: false,
  }));
}

async function stopCapture(tabId: number, requests: any[]): Promise<void> {
  seedCapture(tabId, requests);
  const result = await networkCaptureTool.execute({ action: 'stop' });
  expect(result.isError).toBe(false);
}

const capturedRequest = {
  requestId: 'r1',
  url: 'https://api.example.com/login?token=secret-token',
  method: 'POST',
  type: 'Fetch',
  requestTime: START,
  responseTime: START + 50,
  requestHeaders: {
    Authorization: 'Bearer secret',
    Cookie: 'sid=abc',
    'Content-Type': 'application/json',
  },
  responseHeaders: { 'Content-Type': 'application/json' },
  requestBody: '{"password":"hunter2"}',
  responseBody: '{"token":"abc"}',
  statusCode: 200,
  statusText: 'OK',
  mimeType: 'application/json',
};

beforeEach(() => {
  keepalive.acquire.mockReset();
  keepalive.acquire.mockImplementation(() => vi.fn());
  native.callNativeFileOperation.mockReset();
  networkCaptureStartTool.captureData.clear();
  (networkDebuggerStartTool as any).captureData.clear();
  const storage = chrome.storage.local as any;
  storage.get.mockReset().mockResolvedValue({});
  storage.set.mockReset().mockResolvedValue(undefined);
});

describe('chrome_network_capture HAR actions', () => {
  it('stores the last stop result per tab and exports it inline', async () => {
    await stopCapture(501, [capturedRequest]);

    const result = await networkCaptureTool.execute({ action: 'export_har', tabId: 501 });
    expect(result.isError).toBe(false);
    const payload = json(result);
    expect(payload.success).toBe(true);
    expect(payload.inline).toBe(true);
    expect(payload.entries).toBe(1);
    expect(payload).not.toHaveProperty('redacted');
    expect(payload.har.log.version).toBe('1.2');
    const entry = payload.har.log.entries[0];
    expect(entry.request.headers.find((h: any) => h.name === 'Authorization').value).toBe(
      'Bearer secret',
    );
    expect(decodeURIComponent(entry.request.url)).toContain('secret-token');
    expect(entry.request.postData.text).toContain('hunter2');
  });

  it('exports only the requested tab', async () => {
    await stopCapture(502, [capturedRequest]);
    await stopCapture(503, [
      { ...capturedRequest, url: 'https://other.example.com/rec', requestId: 'r2' },
    ]);

    const payload = json(await networkCaptureTool.execute({ action: 'export_har', tabId: 502 }));
    expect(payload.tabId).toBe(502);
    expect(payload.har.log.entries[0].request.url).toContain('api.example.com');
  });

  it('errors when no capture is stored for the tab', async () => {
    const result = await networkCaptureTool.execute({ action: 'export_har', tabId: 987654 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/No stored capture/);
  });

  it('stages large HARs through bridge uploads instead of inlining them', async () => {
    await stopCapture(504, [
      { ...capturedRequest, responseBody: 'x'.repeat(300 * 1024), requestId: 'big' },
    ]);
    native.callNativeFileOperation.mockResolvedValue({
      success: true,
      filePath: '/uploads/network-capture.har',
    });

    const result = await networkCaptureTool.execute({ action: 'export_har', tabId: 504 });
    expect(result.isError).toBe(false);
    const payload = json(result);
    expect(payload.inline).toBe(false);
    expect(payload.filePath).toBe('/uploads/network-capture.har');
    expect(payload.bytes).toBeGreaterThan(256 * 1024);
    expect(payload.har).toBeUndefined();
    expect(native.callNativeFileOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'prepareFile',
        fileName: expect.stringMatching(/\.har$/),
        base64Data: expect.any(String),
      }),
      60000,
    );
  });

  it('reports a staging failure for large HARs', async () => {
    await stopCapture(505, [
      { ...capturedRequest, responseBody: 'x'.repeat(300 * 1024), requestId: 'big2' },
    ]);
    native.callNativeFileOperation.mockResolvedValue({
      success: false,
      error: 'Bridge is not connected',
    });
    const result = await networkCaptureTool.execute({ action: 'export_har', tabId: 505 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/Bridge is not connected/);
  });

  it('imports inline HAR with raw values and bounds history', async () => {
    const existing = Array.from({ length: 20 }, (_, i) => ({
      id: `old${i}`,
      time: START - i * 1000,
      method: 'GET',
      url: `https://old.example.com/${i}`,
      status: 200,
      elapsedMs: 1,
      headers: [],
      body: '',
      followRedirects: true,
      timeout: 15,
    }));
    (chrome.storage.local.get as any).mockResolvedValue({ [WORKBENCH_HISTORY_KEY]: existing });

    const result = await networkCaptureTool.execute({
      action: 'import_har',
      har: harDocument(),
    });
    expect(result.isError).toBe(false);
    const payload = json(result);
    expect(payload.imported).toBe(1);
    expect(payload.totalEntries).toBe(20);
    expect(payload).not.toHaveProperty('redacted');
    expect(payload.storageKey).toBe(WORKBENCH_HISTORY_KEY);

    const stored = (chrome.storage.local.set as any).mock.calls[0][0][WORKBENCH_HISTORY_KEY];
    expect(stored).toHaveLength(20);
    expect(stored[0].url).toContain('api.example.com');
    expect(stored[0].headers.find((h: any) => h.key === 'Authorization').value).toBe(
      'Bearer header-secret',
    );
    expect(decodeURIComponent(stored[0].url)).toContain('query-secret');
    expect(stored[19].url).toContain('old.example.com/18');
  });

  it('imports from a bridge filePath', async () => {
    const buffer = Buffer.from(JSON.stringify(harDocument()), 'utf8');
    native.callNativeFileOperation.mockResolvedValue({
      success: true,
      size: buffer.length,
      fileName: 'capture.har',
      base64Data: buffer.toString('base64'),
    });

    const result = await networkCaptureTool.execute({
      action: 'import_har',
      filePath: '/uploads/capture.har',
    });
    expect(result.isError).toBe(false);
    expect(json(result).imported).toBe(1);
    expect(native.callNativeFileOperation).toHaveBeenCalledWith(
      { action: 'readBase64File', filePath: '/uploads/capture.har', maxBytes: MAX_HAR_BYTES },
      60000,
    );
  });

  it('rejects oversized HAR files before decoding', async () => {
    native.callNativeFileOperation.mockResolvedValue({
      success: true,
      size: 6 * 1024 * 1024,
      fileName: 'huge.har',
      base64Data: '',
    });
    const result = await networkCaptureTool.execute({
      action: 'import_har',
      filePath: '/uploads/huge.har',
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/over the 5242880 byte limit/);
  });

  it('rejects invalid HAR documents', async () => {
    const result = await networkCaptureTool.execute({
      action: 'import_har',
      har: { log: { version: '1.2', entries: {} } },
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/Invalid HAR/);
  });

  it('requires an inline HAR, filePath, or fileUrl', async () => {
    const result = await networkCaptureTool.execute({ action: 'import_har' });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/requires one of/);
  });
});
