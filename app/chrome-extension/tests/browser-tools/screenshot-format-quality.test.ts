// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cdp = vi.hoisted(() => ({
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  withSession: vi.fn(async <T>(_tabId: number, _owner: string, fn: () => Promise<T>) => fn()),
  hasOwner: vi.fn(() => false),
  sendCommand: vi.fn(async (_tabId: number, _method: string, _params?: any) => ({})),
}));

vi.mock('@/utils/cdp-session-manager', () => ({ cdpSessionManager: cdp }));

const imageMocks = vi.hoisted(() => ({
  createImageBitmapFromUrl: vi.fn(async () => ({ width: 100, height: 200, close: vi.fn() })),
  cropAndResizeImage: vi.fn(async () => ({ canvas: true })),
  canvasToDataURL: vi.fn(() => 'data:image/png;base64,QUJD'),
  stitchImages: vi.fn(),
  compressBase64Image: vi.fn(async () => ({
    base64: 'Q09NUA==',
    mimeType: 'image/jpeg',
    width: 100,
    height: 200,
  })),
  resizeAndEncodeImage: vi.fn(async (_b: string, _m: string, w: number, h: number) => ({
    base64: 'UkVT',
    mimeType: 'image/png',
    width: w,
    height: h,
  })),
  readImageDimensions: vi.fn(() => ({ width: 100, height: 200 })),
}));

vi.mock('../../utils/image-utils', () => imageMocks);

import { screenshotTool } from '../../entrypoints/background/tools/browser/screenshot';

const downloads = { download: vi.fn(async () => 7), search: vi.fn(async () => []) };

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
      sendMessage: vi.fn(async () => ({})),
      captureVisibleTab: vi.fn(async () => {
        throw new Error('visible boom');
      }),
      update: vi.fn(),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    scripting: { executeScript: vi.fn().mockResolvedValue([]) },
    downloads,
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

function sendCommand(params: Record<string, any>) {
  cdp.sendCommand.mockImplementation(async (_tabId: number, method: string) => {
    if (method === 'Page.getLayoutMetrics') {
      return {
        cssLayoutViewport: { clientWidth: 800, clientHeight: 600, pageX: 0, pageY: 0 },
        cssContentSize: { width: 800, height: 600 },
      };
    }
    if (method === 'Page.captureScreenshot') {
      params.captured = true;
      return { data: 'QUJD' };
    }
    if (method === 'Runtime.evaluate') return { result: { value: 1 } };
    return {};
  });
}

function captureParams(): any[] {
  return cdp.sendCommand.mock.calls
    .filter(([, method]) => method === 'Page.captureScreenshot')
    .map(([, , params]) => params);
}

function textPayload(res: any): any {
  return JSON.parse(res.content.find((item: any) => item.type === 'text').text);
}

function imageBlock(res: any): any {
  return res.content.find((item: any) => item.type === 'image');
}

beforeEach(() => {
  vi.clearAllMocks();
  installChromeMock();
  sendCommand({});
  imageMocks.resizeAndEncodeImage.mockImplementation(
    async (_b: string, _m: string, w: number, h: number) => ({
      base64: 'UkVT',
      mimeType: 'image/png',
      width: w,
      height: h,
    }),
  );
});

describe('chrome_screenshot format and quality', () => {
  it('captures explicit JPEG at the requested quality', async () => {
    const res = await screenshotTool.execute({
      name: 'shot',
      tabId: 5,
      storeBase64: true,
      savePng: false,
      format: 'jpeg',
      quality: 55,
    } as any);

    expect(captureParams()[0]).toMatchObject({ format: 'jpeg', quality: 55 });
    expect(imageBlock(res).mimeType).toBe('image/jpeg');
  });

  it('returns an image block by default without writing a file', async () => {
    const res = await screenshotTool.execute({ name: 'default', tabId: 5 } as any);
    expect(imageBlock(res)).toBeTruthy();
    expect(imageBlock(res).mimeType).toMatch(/^image\//);
    expect(downloads.download).not.toHaveBeenCalled();
    const payload = textPayload(res);
    expect(payload).not.toHaveProperty('fileSaved');
    expect(payload).not.toHaveProperty('filename');
  });

  it('clamps quality to 1-100', async () => {
    await screenshotTool.execute({
      name: 'high',
      tabId: 5,
      storeBase64: true,
      savePng: false,
      format: 'jpeg',
      quality: 999,
    } as any);
    await screenshotTool.execute({
      name: 'low',
      tabId: 5,
      storeBase64: true,
      savePng: false,
      format: 'jpeg',
      quality: -4,
    } as any);

    const params = captureParams();
    expect(params[0].quality).toBe(100);
    expect(params[1].quality).toBe(1);
  });

  it('keeps explicit PNG as PNG even with storeBase64', async () => {
    const res = await screenshotTool.execute({
      name: 'shot',
      tabId: 5,
      storeBase64: true,
      savePng: false,
      format: 'png',
    } as any);

    expect(captureParams()[0]).toMatchObject({ format: 'png' });
    expect(captureParams()[0].quality).toBeUndefined();
    expect(imageBlock(res).mimeType).toBe('image/png');
  });

  it('preserves the legacy storeBase64 compression when no format is given', async () => {
    await screenshotTool.execute({
      name: 'legacy',
      tabId: 5,
      storeBase64: true,
      savePng: false,
    } as any);

    expect(captureParams()[0]).toMatchObject({ format: 'jpeg', quality: 80 });
  });

  it('saves with an extension that matches the encoded MIME', async () => {
    const res = await screenshotTool.execute({
      name: 'saved',
      tabId: 5,
      savePng: true,
      format: 'jpeg',
      quality: 70,
    } as any);

    expect(imageBlock(res)).toBeTruthy();
    const [call] = downloads.download.mock.calls[0] as any[];
    expect(call.url).toMatch(/^data:image\/jpeg;base64,/);
    expect(call.filename).toMatch(/\.jpg$/);
    const payload = textPayload(res);
    expect(payload.fileSaved).toBe(true);
    expect(payload.filename).toMatch(/\.jpg$/);
  });

  it('saves PNG with a .png extension when the response is save-only', async () => {
    await screenshotTool.execute({
      name: 'saved',
      tabId: 5,
      savePng: true,
      storeBase64: false,
    } as any);

    const [call] = downloads.download.mock.calls[0] as any[];
    expect(call.url).toMatch(/^data:image\/png;base64,/);
    expect(call.filename).toMatch(/\.png$/);
  });

  it('uses the requested format and quality for device batches', async () => {
    const res = await screenshotTool.execute({
      name: 'batch',
      tabId: 5,
      devices: ['iphone-14'],
      format: 'jpeg',
      quality: 60,
      savePng: true,
    } as any);

    expect(res.isError).toBe(false);
    expect(captureParams()[0]).toMatchObject({ format: 'jpeg', quality: 60 });

    const [call] = downloads.download.mock.calls[0] as any[];
    expect(call.url).toMatch(/^data:image\/jpeg;base64,/);
    expect(call.filename).toMatch(/\.jpg$/);
  });
});
