// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  compactNetworkResponseBody,
  networkRequestTool,
} from '../../entrypoints/background/tools/browser/network-request';

function parse(result: any): any {
  return JSON.parse(result.content[0].text);
}

describe('compactNetworkResponseBody', () => {
  it('truncates large string bodies with a clear marker and byte flags', () => {
    const result: any = {
      success: true,
      response: { status: 200, headers: {}, body: 'x'.repeat(100) },
    };

    const stats = compactNetworkResponseBody(result, 10, false);

    expect(stats.bodyTruncated).toBe(true);
    expect(stats.totalBytes).toBe(100);
    expect(stats.bodyBytes).toBe(10);
    expect(result.response.body.startsWith('x'.repeat(10))).toBe(true);
    expect(result.response.body).toMatch(/truncated: 10 of 100 bytes/);
    expect(result.response.bodyTruncated).toBe(true);
    expect(result.response.status).toBe(200);
  });

  it('truncates serialized JSON bodies safely', () => {
    const body = { hello: 'world', nested: { list: [1, 2, 3] } };
    const result: any = { success: true, response: { status: 200, headers: {}, body } };
    const total = Buffer.byteLength(JSON.stringify(body));

    const stats = compactNetworkResponseBody(result, 12, false);

    expect(stats.bodyTruncated).toBe(true);
    expect(stats.totalBytes).toBe(total);
    expect(typeof result.response.body).toBe('string');
    expect(result.response.body).toMatch(/truncated: 12 of \d+ bytes/);
  });

  it('keeps the original JSON object when under the cap', () => {
    const body = { ok: true };
    const result: any = { success: true, response: { status: 200, headers: {}, body } };

    compactNetworkResponseBody(result, 65536, false);

    expect(result.response.body).toEqual(body);
    expect(result.response.bodyTruncated).toBe(false);
    expect(result.response.totalBytes).toBe(Buffer.byteLength(JSON.stringify(body)));
  });

  it('fullResponse=true disables truncation', () => {
    const result: any = {
      success: true,
      response: { status: 200, headers: {}, body: 'x'.repeat(100) },
    };

    compactNetworkResponseBody(result, 5, true);

    expect(result.response.body).toBe('x'.repeat(100));
    expect(result.response.bodyTruncated).toBe(false);
    expect(result.response.totalBytes).toBe(100);
  });

  it('maxResponseBytes=0 disables truncation', () => {
    const result: any = {
      success: true,
      response: { status: 200, headers: {}, body: 'x'.repeat(100) },
    };

    compactNetworkResponseBody(result, 0, false);

    expect(result.response.body).toBe('x'.repeat(100));
    expect(result.response.bodyTruncated).toBe(false);
  });
});

describe('chrome_network_request compaction', () => {
  let sent: any[];

  beforeEach(() => {
    sent = [];
    (globalThis as any).chrome = {
      tabs: {
        query: vi.fn(async () => [{ id: 7, url: 'https://example.com/', active: true }]),
        sendMessage: vi.fn(async (_tabId: number, message: any) => {
          if (message?.action === 'chrome_network_request_ping') return { status: 'pong' };
          sent.push(message);
          return {
            success: true,
            response: {
              status: 201,
              statusText: 'Created',
              headers: { 'content-type': 'text/plain' },
              body: 'abcdef',
            },
          };
        }),
        get: vi.fn(),
      },
      scripting: { executeScript: vi.fn(async () => undefined) },
      debugger: {
        onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
        onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
      },
    };
  });

  it('forwards formData unchanged and reports body flags', async () => {
    const formData = {
      fields: { a: '1' },
      files: [{ name: 'f', filePath: '/tmp/x.bin' }],
    };

    const res = await networkRequestTool.execute({
      url: 'https://example.com/upload',
      method: 'POST',
      formData,
      maxResponseBytes: 3,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0].formData).toEqual(formData);
    const payload = parse(res);
    expect(payload.success).toBe(true);
    expect(payload.response.status).toBe(201);
    expect(payload.response.bodyTruncated).toBe(true);
    expect(payload.response.body).toMatch(/truncated: 3 of 6 bytes/);
    expect(payload.bodyBytes).toBe(3);
    expect(payload.totalBytes).toBe(6);
  });
});
