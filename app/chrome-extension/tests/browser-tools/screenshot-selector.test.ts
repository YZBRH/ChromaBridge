// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const imageMocks = vi.hoisted(() => ({
  createImageBitmapFromUrl: vi.fn(async () => ({ width: 100, height: 50, close: vi.fn() })),
  cropAndResizeImage: vi.fn(async () => ({ canvas: true })),
  canvasToDataURL: vi.fn(() => 'data:image/png;base64,AAAA'),
  stitchImages: vi.fn(),
  compressImage: vi.fn(),
  compressBase64Image: vi.fn(async () => ({
    base64: 'Q09NUFJFU1NE',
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

let chromeMock: any;
let sentMessages: any[];

beforeEach(() => {
  imageMocks.createImageBitmapFromUrl.mockClear();
  imageMocks.cropAndResizeImage.mockClear();
  imageMocks.canvasToDataURL.mockClear();

  sentMessages = [];
  chromeMock = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn(async (_tabId: number, message: any) => {
        sentMessages.push(message);
        if (String(message?.action || '').endsWith('_ping')) return { status: 'pong' };
        if (message?.action === 'preparePageForCapture') return { success: true };
        if (message?.action === 'getPageDetails') return PAGE_DETAILS;
        if (message?.action === 'getElementDetails') {
          return {
            devicePixelRatio: 1,
            rect: { x: 10, y: 20, width: 100, height: 50 },
          };
        }
        if (message?.action === 'resetPageAfterCapture') return { success: true };
        if (message?.action === 'scrollPage') return { newScrollY: 0 };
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
  (globalThis as any).chrome = chromeMock;
});

async function runScreenshot(args: Record<string, unknown>) {
  return screenshotTool.execute({
    name: 'element',
    tabId: 5,
    savePng: false,
    storeBase64: false,
    ...args,
  } as any);
}

function sentActions(): string[] {
  return sentMessages.map((message) => String(message?.action || ''));
}

describe('chrome_screenshot selector handling', () => {
  it('captures the selected element when fullPage is omitted', async () => {
    const res = await runScreenshot({ selector: '#hero' });

    expect(res.isError).toBe(false);
    expect(sentActions()).toContain('getElementDetails');
    expect(sentMessages.find((m) => m.action === 'getElementDetails')).toEqual(
      expect.objectContaining({ selector: '#hero' }),
    );
    // The full-page branch must not run for a selector.
    expect(sentActions()).not.toContain('scrollPage');
    expect(imageMocks.cropAndResizeImage).toHaveBeenCalledTimes(1);

    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.success).toBe(true);
    expect(payload.imageWidth).toBe(100);
    expect(payload.imageHeight).toBe(50);
  });

  it('lets the selector win even when fullPage is explicitly true', async () => {
    const res = await runScreenshot({ selector: '#hero', fullPage: true });

    expect(res.isError).toBe(false);
    expect(sentActions()).toContain('getElementDetails');
    expect(sentActions()).not.toContain('scrollPage');

    const payload = JSON.parse((res.content[0] as any).text);
    expect(payload.imageWidth).toBe(100);
    expect(payload.imageHeight).toBe(50);
  });
});
