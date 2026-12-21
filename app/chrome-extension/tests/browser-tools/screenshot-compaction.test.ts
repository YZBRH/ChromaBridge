// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const imageMocks = vi.hoisted(() => ({
  createImageBitmapFromUrl: vi.fn(async () => ({ width: 100, height: 50, close: vi.fn() })),
  cropAndResizeImage: vi.fn(async () => ({ canvas: true })),
  canvasToDataURL: vi.fn(() => 'data:image/png;base64,AAAA'),
  stitchImages: vi.fn(),
  compressImage: vi.fn(),
  compressBase64Image: vi.fn(async () => ({
    base64: 'Q09NUFJFU1NFRA==',
    mimeType: 'image/jpeg',
    width: 70,
    height: 35,
  })),
  resizeAndEncodeImage: vi.fn(async () => ({
    base64: 'AAAA',
    mimeType: 'image/png',
    width: 100,
    height: 50,
  })),
  readImageDimensions: vi.fn(() => null),
}));

vi.mock('../../utils/image-utils', () => imageMocks);

import { screenshotTool } from '../../entrypoints/background/tools/browser/screenshot';

const PAGE_DETAILS = {
  totalWidth: 1000,
  totalHeight: 2000,
  viewportWidth: 800,
  viewportHeight: 600,
  devicePixelRatio: 1,
  currentScrollX: 0,
  currentScrollY: 0,
};

function installChromeMock() {
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn(async (_tabId: number, message: any) => {
        if (String(message?.action || '').endsWith('_ping')) return { status: 'pong' };
        if (message?.action === 'preparePageForCapture') return { success: true };
        if (message?.action === 'getPageDetails') return PAGE_DETAILS;
        if (message?.action === 'resetPageAfterCapture') return { success: true };
        return {};
      }),
      captureVisibleTab: vi.fn().mockResolvedValue('data:image/png;base64,VISIBLE'),
      update: vi.fn(),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn().mockResolvedValue([]) },
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), remove: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      id: 'test-extension-id',
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
}

async function runScreenshot(args: Record<string, unknown> = {}) {
  return screenshotTool.execute({
    name: 'compact',
    tabId: 5,
    savePng: false,
    fullPage: false,
    storeBase64: true,
    ...args,
  } as any);
}

function imageBlock(res: any) {
  return res.content.find((c: any) => c.type === 'image');
}

function textPayload(res: any) {
  const text = res.content.find((c: any) => c.type === 'text')?.text;
  return JSON.parse(text);
}

describe('chrome_screenshot base64 compaction', () => {
  beforeEach(() => {
    installChromeMock();
    delete process.env.CHROME_MCP_LEGACY_BASE64_TEXT;
    imageMocks.compressImage.mockClear();
  });

  afterEach(() => {
    delete process.env.CHROME_MCP_LEGACY_BASE64_TEXT;
  });

  it('returns the image block plus metadata without duplicating base64 by default', async () => {
    const res = await runScreenshot();

    expect(res.isError).toBe(false);
    const image = imageBlock(res);
    expect(image).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    expect(image.data).toBe('Q09NUFJFU1NFRA==');

    const payload = textPayload(res);
    expect(payload).toEqual({
      success: true,
      mimeType: 'image/jpeg',
      width: 70,
      height: 35,
      tabId: 5,
      url: 'https://example.com/',
      base64Bytes: 10,
    });
    expect(payload).not.toHaveProperty('base64Data');
  });

  it('restores the text base64 copy when includeTextBase64=true', async () => {
    const res = await runScreenshot({ includeTextBase64: true });

    const image = imageBlock(res);
    const payload = textPayload(res);
    expect(payload.base64Data).toBe(image.data);
  });

  it('restores the text base64 copy when CHROME_MCP_LEGACY_BASE64_TEXT=1', async () => {
    process.env.CHROME_MCP_LEGACY_BASE64_TEXT = '1';

    const res = await runScreenshot();

    const image = imageBlock(res);
    const payload = textPayload(res);
    expect(payload.base64Data).toBe(image.data);
  });
});
