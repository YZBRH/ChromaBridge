// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async () => ({})),
    withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
  },
}));

import {
  applyCaptureBodyBudget,
  base64ByteLength,
} from '../../entrypoints/background/tools/browser/network-capture-budget';
import { networkCaptureStartTool } from '../../entrypoints/background/tools/browser/network-capture-web-request';
import { networkDebuggerStartTool } from '../../entrypoints/background/tools/browser/network-capture-debugger';

function _body(result: any): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  networkCaptureStartTool.captureData.clear();
  (networkDebuggerStartTool as any).captureData.clear();
});

describe('capture body budget helper', () => {
  it('truncates oversized text bodies per item and flags them', () => {
    const requests: any[] = [{ requestId: 'r1', requestBody: 'x'.repeat(100), bodyBytes: 0 }];

    const totals = applyCaptureBodyBudget(requests, {
      maxBodyBytes: 10,
      maxTotalBytes: 1000,
    });

    expect(totals.bodyBytes).toBe(100);
    expect(totals.bodyBytesIncluded).toBe(10);
    expect(totals.bodiesTruncated).toBe(1);
    expect(totals.omittedBodyCount).toBe(0);
    expect(requests[0].bodyBytes).toBe(100);
    expect(requests[0].bodyTruncated).toBe(true);
    expect(requests[0].requestBody.startsWith('x'.repeat(10))).toBe(true);
    expect(requests[0].requestBody).toMatch(/truncated: 10 of 100 bytes/);
  });

  it('converts base64 bodies to a binary marker and reports decoded bytes', () => {
    const base64 = Buffer.from('hello world').toString('base64');
    const requests: any[] = [
      {
        requestId: 'r1',
        responseBody: base64,
        base64Encoded: true,
      },
    ];

    applyCaptureBodyBudget(requests, { maxBodyBytes: 100, maxTotalBytes: 1000 });

    expect(requests[0].responseBody).toEqual({
      binary: true,
      byteLength: 11,
    });
    expect(requests[0].bodyTruncated).toBe(true);
    expect(base64ByteLength(base64)).toBe(11);
  });

  it('drops bodies once the total budget is exhausted', () => {
    const requests: any[] = [
      { requestId: 'r1', requestBody: 'a'.repeat(8) },
      { requestId: 'r2', requestBody: 'b'.repeat(8) },
      { requestId: 'r3', requestBody: 'c'.repeat(8) },
    ];

    const totals = applyCaptureBodyBudget(requests, {
      maxBodyBytes: 100,
      maxTotalBytes: 10,
    });

    expect(totals.omittedBodyCount).toBe(1);
    expect(totals.bodiesTruncated).toBe(2);
    expect(requests[0].requestBody).toBe('a'.repeat(8));
    expect(requests[1].requestBody).toMatch(/^bb/);
    expect(requests[2].requestBody).toBeUndefined();
    expect(requests[1].bodyTruncated).toBe(true);
  });

  it('fullBodies keeps verbatim bodies without caps or markers', () => {
    const base64 = Buffer.from('payload').toString('base64');
    const requests: any[] = [{ requestId: 'r1', responseBody: base64, base64Encoded: true }];

    const totals = applyCaptureBodyBudget(requests, {
      maxBodyBytes: 1,
      maxTotalBytes: 1,
      fullBodies: true,
    });

    expect(requests[0].responseBody).toBe(base64);
    expect(requests[0].bodyTruncated).toBe(false);
    expect(totals.bodiesTruncated).toBe(0);
    expect(totals.bodyBytes).toBe(7);
  });
});

describe('webRequest stop path compaction', () => {
  it('applies caps, flags, and keeps common-header dedup', async () => {
    networkCaptureStartTool.captureData.set(77, {
      tabId: 77,
      tabUrl: 'https://example.com/',
      tabTitle: 'Example',
      startTime: Date.now() - 10,
      requests: {
        r1: {
          requestId: 'r1',
          url: 'https://example.com/api',
          method: 'POST',
          type: 'xmlhttprequest',
          requestTime: 1,
          requestHeaders: { 'x-shared': 'yes' },
          responseHeaders: { 'content-type': 'application/json' },
          requestBody: 'x'.repeat(100),
        },
      },
      maxCaptureTime: 0,
      inactivityTimeout: 0,
      includeStatic: false,
      limitReached: false,
    } as any);

    const res = await networkCaptureStartTool.stopCapture(77, {
      maxBodyBytes: 10,
      maxTotalBytes: 1000,
    });

    expect(res.success).toBe(true);
    const data = res.data;
    expect(data.bodiesTruncated).toBe(1);
    expect(data.bodyBytes).toBe(100);
    expect(data.bodyBytesIncluded).toBe(10);
    expect(data.requests).toHaveLength(1);
    expect(data.requests[0].bodyTruncated).toBe(true);
    expect(data.requests[0].bodyBytes).toBe(100);
    expect(data.requests[0].requestBody).toMatch(/truncated: 10 of 100 bytes/);
    // Common headers still move to the top-level summary.
    expect(data.commonRequestHeaders).toEqual({ 'x-shared': 'yes' });
    expect(data.requests[0].requestHeaders).toBeUndefined();
    expect(data.requests[0].specificRequestHeaders).toEqual({});
  });

  it('falls back to the budget stored when the capture was started', async () => {
    networkCaptureStartTool.captureData.set(78, {
      tabId: 78,
      tabUrl: 'https://example.com/',
      tabTitle: 'Example',
      startTime: Date.now() - 10,
      requests: {
        r1: {
          requestId: 'r1',
          url: 'https://example.com/api',
          method: 'POST',
          type: 'xmlhttprequest',
          requestTime: 1,
          requestBody: 'y'.repeat(50),
        },
      },
      maxCaptureTime: 0,
      inactivityTimeout: 0,
      includeStatic: false,
      bodyBudget: { maxBodyBytes: 5, maxTotalBytes: 1000 },
      limitReached: false,
    } as any);

    const res = await networkCaptureStartTool.stopCapture(78);

    expect(res.success).toBe(true);
    expect(res.data.requests[0].bodyTruncated).toBe(true);
    expect(res.data.requests[0].requestBody).toMatch(/truncated: 5 of 50 bytes/);
    expect(res.data.settingsUsed.maxBodyBytes).toBe(5);
  });
});

describe('debugger stop path compaction', () => {
  it('bounds response bodies and converts base64 to binary markers', async () => {
    const base64 = Buffer.from('screenshot-ish payload').toString('base64');
    (networkDebuggerStartTool as any).captureData.set(88, {
      startTime: Date.now() - 10,
      tabUrl: 'https://example.com/',
      tabTitle: 'Example',
      maxCaptureTime: 0,
      inactivityTimeout: 0,
      includeStatic: false,
      limitReached: false,
      requests: {
        r1: {
          requestId: 'r1',
          url: 'https://example.com/api',
          method: 'GET',
          type: 'XHR',
          status: 'complete',
          requestTime: 1,
          responseBody: base64,
          base64Encoded: true,
        },
      },
    });

    const res = await networkDebuggerStartTool.stopCapture(88, false, {
      maxBodyBytes: 10,
      maxTotalBytes: 1000,
    });

    expect(res.success).toBe(true);
    expect(res.data.bodiesTruncated).toBe(1);
    expect(res.data.requests[0].responseBody).toEqual({
      binary: true,
      byteLength: 22,
    });
    expect(res.data.requests[0].bodyBytes).toBe(22);
    expect(res.data.requests[0].bodyTruncated).toBe(true);
  });
});
