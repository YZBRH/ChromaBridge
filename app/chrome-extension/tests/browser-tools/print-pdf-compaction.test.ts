// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(async (_tabId: number, method: string) => {
    if (method === 'Page.printToPDF') return { data: 'JVBERi0=' };
    return {};
  }),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    withSession: vi.fn(async (_tabId: number, _label: string, fn: () => Promise<void>) => fn()),
    sendCommand: mocks.sendCommand,
  },
}));

import { printPdfTool } from '../../entrypoints/background/tools/browser/print-pdf';

beforeEach(() => {
  delete process.env.CHROME_MCP_LEGACY_BASE64_TEXT;
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        url: 'https://example.com/',
      })),
      query: vi.fn().mockResolvedValue([]),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      id: 'test-extension-id',
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
});

afterEach(() => {
  delete process.env.CHROME_MCP_LEGACY_BASE64_TEXT;
});

describe('chrome_print_pdf base64 compaction', () => {
  it('returns an embedded PDF resource plus metadata when returnBase64=true', async () => {
    const res = await printPdfTool.execute({ tabId: 5, returnBase64: true });

    expect(res.isError).toBe(false);
    const resource = res.content.find((c: any) => c.type === 'resource') as any;
    expect(resource).toBeDefined();
    expect(resource.resource).toMatchObject({
      mimeType: 'application/pdf',
      blob: 'JVBERi0=',
    });
    expect(typeof resource.resource.uri).toBe('string');
    expect(resource.resource.uri.length).toBeGreaterThan(0);

    const payload = JSON.parse((res.content.find((c: any) => c.type === 'text') as any).text);
    expect(payload).toMatchObject({
      success: true,
      tabId: 5,
      bytes: 5,
      saved: false,
      mimeType: 'application/pdf',
      base64Bytes: 5,
      uri: resource.resource.uri,
    });
    expect(payload).not.toHaveProperty('base64');
  });

  it('keeps base64 in the text payload under the legacy flag', async () => {
    process.env.CHROME_MCP_LEGACY_BASE64_TEXT = '1';

    const res = await printPdfTool.execute({ tabId: 5, returnBase64: true });

    expect(res.content.find((c: any) => c.type === 'resource')).toBeUndefined();
    const payload = JSON.parse((res.content.find((c: any) => c.type === 'text') as any).text);
    expect(payload.base64).toBe('JVBERi0=');
  });

  it('omits base64 entirely when returnBase64 is false', async () => {
    const res = await printPdfTool.execute({ tabId: 5 });

    expect(res.content.find((c: any) => c.type === 'resource')).toBeUndefined();
    const payload = JSON.parse((res.content.find((c: any) => c.type === 'text') as any).text);
    expect(payload).not.toHaveProperty('base64');
  });
});
