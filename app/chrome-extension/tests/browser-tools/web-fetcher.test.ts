// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { webFetcherTool } from '../../entrypoints/background/tools/browser/web-fetcher';

let chromeMock: any;

beforeEach(() => {
  chromeMock = {
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: false,
        status: 'complete',
        url: 'https://example.com/',
        title: 'Example',
      })),
      create: vi.fn(async ({ url }: any) => ({
        id: 77,
        windowId: 1,
        active: false,
        status: 'loading',
        url,
        title: '',
      })),
      remove: vi.fn().mockResolvedValue(undefined),
      sendMessage: vi.fn(async (_tabId: number, message: any) => {
        if (message?.action?.endsWith('_ping')) return { status: 'pong' };
        return { success: true, textContent: 'hello world' };
      }),
    },
    scripting: { executeScript: vi.fn().mockResolvedValue([{ result: {} }]) },
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), remove: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    debugger: {
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      id: 'test-extension-id',
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
  (globalThis as any).chrome = chromeMock;
});

describe('chrome_get_web_content', () => {
  it('creates a silent temporary tab, waits for completion, then closes it', async () => {
    const res = await webFetcherTool.execute({ url: 'https://example.com/', textContent: true });

    expect(res.isError).toBe(false);
    expect(chromeMock.tabs.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/', active: false }),
    );
    expect(chromeMock.tabs.get).toHaveBeenCalledWith(77);
    expect(chromeMock.tabs.remove).toHaveBeenCalledWith(77);
    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.textContent).toBe('hello world');
  });

  it('keeps an existing tab open when no tabId was supplied', async () => {
    chromeMock.tabs.query.mockResolvedValue([
      { id: 5, windowId: 1, url: 'https://example.com/', title: 'Example' },
    ]);

    const res = await webFetcherTool.execute({ url: 'https://example.com/' });

    expect(res.isError).toBe(false);
    expect(chromeMock.tabs.create).not.toHaveBeenCalled();
    expect(chromeMock.tabs.remove).not.toHaveBeenCalled();
  });

  it('treats an explicit but missing tabId as a hard error', async () => {
    chromeMock.tabs.get.mockRejectedValue(new Error('No tab with id: 123'));

    const res = await webFetcherTool.execute({ tabId: 123 });

    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/Tab not found: 123/);
  });
});

describe('chrome_get_web_content compaction', () => {
  const LONG_TEXT = 'abcdefghij'.repeat(5000); // 50,000 chars
  const LONG_HTML = '<p>' + 'x'.repeat(300_000) + '</p>'; // 300,007 chars

  function mockResponses() {
    chromeMock.tabs.sendMessage.mockImplementation(async (_tabId: number, message: any) => {
      if (message?.action?.endsWith('_ping')) return { status: 'pong' };
      if (message?.action === 'getTextContent') {
        return {
          success: true,
          textContent: LONG_TEXT,
          article: {
            title: 'Article',
            byline: 'Byline',
            siteName: 'Site',
            excerpt: 'Excerpt',
            lang: 'en',
          },
          metadata: { description: 'meta' },
        };
      }
      if (message?.action === 'getHtmlContent') {
        return { success: true, htmlContent: LONG_HTML };
      }
      return { success: false };
    });
  }

  it('caps textContent at 20,000 chars by default and keeps metadata', async () => {
    mockResponses();

    const res = await webFetcherTool.execute({ tabId: 1 });

    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.success).toBe(true);
    expect(payload.textContent).toHaveLength(20_000);
    expect(payload.textTotalChars).toBe(50_000);
    expect(payload.textTruncated).toBe(true);
    expect(payload.textNextOffset).toBe(20_000);
    expect(payload.article).toEqual({
      title: 'Article',
      byline: 'Byline',
      siteName: 'Site',
      excerpt: 'Excerpt',
      lang: 'en',
    });
    expect(payload.metadata).toEqual({ description: 'meta' });
  });

  it('applies offset and reports the next text offset', async () => {
    mockResponses();

    const res = await webFetcherTool.execute({ tabId: 1, offset: 10_000 });

    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.textContent).toHaveLength(20_000);
    expect(payload.textContent.startsWith(LONG_TEXT.slice(10_000, 10_100))).toBe(true);
    expect(payload.textTotalChars).toBe(50_000);
    expect(payload.textNextOffset).toBe(30_000);
  });

  it('caps the selector path identically and forwards the selector', async () => {
    mockResponses();

    const res = await webFetcherTool.execute({ tabId: 1, selector: '#main' });

    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.textContent).toHaveLength(20_000);
    expect(payload.textTruncated).toBe(true);
    expect(chromeMock.tabs.sendMessage).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ action: 'getTextContent', selector: '#main' }),
    );
  });

  it('full=true or maxChars=0 disables the text cap', async () => {
    mockResponses();

    const fullRes = await webFetcherTool.execute({ tabId: 1, full: true });
    const fullPayload = JSON.parse((fullRes.content[0] as any).text);
    expect(fullPayload.textContent).toHaveLength(50_000);
    expect(fullPayload.textTruncated).toBe(false);
    expect(fullPayload.textTotalChars).toBe(50_000);
    expect(fullPayload.textNextOffset).toBeNull();

    const zeroRes = await webFetcherTool.execute({ tabId: 1, maxChars: 0 });
    const zeroPayload = JSON.parse((zeroRes.content[0] as any).text);
    expect(zeroPayload.textContent).toHaveLength(50_000);
    expect(zeroPayload.textTruncated).toBe(false);
  });

  it('caps htmlContent at 200,000 chars by default', async () => {
    mockResponses();

    const res = await webFetcherTool.execute({ tabId: 1, htmlContent: true });

    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.textContent).toBeUndefined();
    expect(payload.htmlContent).toHaveLength(200_000);
    expect(payload.htmlTotalChars).toBe(LONG_HTML.length);
    expect(payload.htmlTruncated).toBe(true);
    expect(payload.htmlNextOffset).toBe(200_000);
  });

  it('honours maxHtmlChars, offset and full for htmlContent', async () => {
    mockResponses();

    const sliced = JSON.parse(
      (
        (await webFetcherTool.execute({
          tabId: 1,
          htmlContent: true,
          maxHtmlChars: 1000,
          offset: 500,
        })) as any
      ).content[0].text,
    );
    expect(sliced.htmlContent).toHaveLength(1000);
    expect(sliced.htmlTotalChars).toBe(LONG_HTML.length);
    expect(sliced.htmlNextOffset).toBe(1500);
    expect(sliced.htmlContent).toBe(LONG_HTML.slice(500, 1500));

    const full = JSON.parse(
      ((await webFetcherTool.execute({ tabId: 1, htmlContent: true, full: true })) as any)
        .content[0].text,
    );
    expect(full.htmlContent).toHaveLength(LONG_HTML.length);
    expect(full.htmlTruncated).toBe(false);
    expect(full.htmlNextOffset).toBeNull();
  });

  it('rejects invalid cap/offset values', async () => {
    const badMax = await webFetcherTool.execute({ tabId: 1, maxChars: -1 });
    expect(badMax.isError).toBe(true);
    expect((badMax.content[0] as any).text).toMatch(/maxChars/);

    const badHtml = await webFetcherTool.execute({ tabId: 1, maxHtmlChars: 1.2 });
    expect(badHtml.isError).toBe(true);
    expect((badHtml.content[0] as any).text).toMatch(/maxHtmlChars/);

    const badOffset = await webFetcherTool.execute({ tabId: 1, offset: -5 });
    expect(badOffset.isError).toBe(true);
    expect((badOffset.content[0] as any).text).toMatch(/offset/);
  });
});
