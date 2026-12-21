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
    width: 70,
    height: 140,
  })),
  resizeAndEncodeImage: vi.fn(async () => ({
    base64: 'QUJD',
    mimeType: 'image/png',
    width: 100,
    height: 200,
  })),
  readImageDimensions: vi.fn(() => ({ width: 100, height: 200 })),
}));

vi.mock('../../utils/image-utils', () => imageMocks);

import { screenshotTool } from '../../entrypoints/background/tools/browser/screenshot';
import {
  clearEmulationSnapshot,
  rememberEmulation,
} from '../../entrypoints/background/tools/browser/device-emulation';

const defaultSendCommand = async (_tabId: number, method: string) => {
  if (method === 'Page.getLayoutMetrics') {
    return {
      cssLayoutViewport: { clientWidth: 800, clientHeight: 600, pageX: 0, pageY: 0 },
      cssContentSize: { width: 800, height: 600 },
    };
  }
  if (method === 'Page.captureScreenshot') return { data: 'QUJD' };
  if (method === 'Runtime.evaluate') return { result: { value: 1 } };
  return {};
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
    downloads: {
      download: vi.fn(async () => 1),
      search: vi.fn(async () => [{ id: 1, filename: '/home/user/Downloads/screenshot.png' }]),
    },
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

function imagesOf(res: any): any[] {
  return res.content.filter((item: any) => item.type === 'image');
}

function textPayload(res: any): any {
  return JSON.parse(res.content.find((item: any) => item.type === 'text').text);
}

function commandsFor(method: string, tabId = 5): any[] {
  return cdp.sendCommand.mock.calls
    .filter(([id, name]) => id === tabId && name === method)
    .map(([, , params]) => params);
}

beforeEach(() => {
  cdp.attach.mockClear();
  cdp.detach.mockClear();
  cdp.withSession.mockClear();
  cdp.hasOwner.mockClear();
  cdp.sendCommand.mockReset();
  cdp.sendCommand.mockImplementation(defaultSendCommand);
  imageMocks.compressBase64Image.mockClear();
  imageMocks.readImageDimensions.mockClear();
  clearEmulationSnapshot(5);
  installChromeMock();
});

describe('chrome_screenshot single device preset', () => {
  it('applies the preset, tags metadata and restores overrides', async () => {
    const res = await screenshotTool.execute({
      name: 'device-shot',
      tabId: 5,
      device: 'iphone-14',
      fullPage: false,
      storeBase64: true,
      savePng: false,
    } as any);

    expect(res.isError).toBe(false);
    expect(imagesOf(res)).toHaveLength(1);
    const payload = textPayload(res);
    expect(payload).toMatchObject({
      device: 'iphone-14',
      deviceLabel: 'iPhone 14',
      mimeType: 'image/jpeg',
    });
    expect(payload).not.toHaveProperty('base64Data');

    expect(commandsFor('Emulation.setDeviceMetricsOverride')[0]).toEqual({
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true,
    });
    expect(commandsFor('Emulation.setUserAgentOverride')[0].userAgent).toContain('iPhone');
    expect(commandsFor('Emulation.setTouchEmulationEnabled')[0]).toEqual({
      enabled: true,
      maxTouchPoints: 5,
    });

    // Restore: no prior snapshot, so the overrides are cleared.
    expect(commandsFor('Emulation.clearDeviceMetricsOverride').length).toBeGreaterThanOrEqual(1);
    const uaCalls = commandsFor('Emulation.setUserAgentOverride');
    expect(uaCalls[uaCalls.length - 1]).toEqual({ userAgent: '' });
    const touchCalls = commandsFor('Emulation.setTouchEmulationEnabled');
    expect(touchCalls[touchCalls.length - 1]).toEqual({ enabled: false });
    expect(cdp.detach).toHaveBeenCalledWith(5, 'screenshot-device');
  });

  it('replays a prior emulation snapshot instead of clearing it', async () => {
    rememberEmulation(5, {
      viewport: { width: 1024, height: 768, deviceScaleFactor: 2, mobile: false },
      userAgent: 'Prior/1.0',
      touch: false,
    });

    const res = await screenshotTool.execute({
      name: 'restore-me',
      tabId: 5,
      device: 'desktop-1280',
      fullPage: false,
      storeBase64: true,
      savePng: false,
    } as any);
    expect(res.isError).toBe(false);

    const metrics = commandsFor('Emulation.setDeviceMetricsOverride');
    expect(metrics[metrics.length - 1]).toEqual({
      width: 1024,
      height: 768,
      deviceScaleFactor: 2,
      mobile: false,
    });
    const uaCalls = commandsFor('Emulation.setUserAgentOverride');
    expect(uaCalls[uaCalls.length - 1]).toEqual({ userAgent: 'Prior/1.0' });
    const touchCalls = commandsFor('Emulation.setTouchEmulationEnabled');
    expect(touchCalls[touchCalls.length - 1]).toEqual({ enabled: false });
    expect(commandsFor('Emulation.clearDeviceMetricsOverride')).toHaveLength(0);
  });
});

describe('chrome_screenshot device batch', () => {
  it('returns one image block per device plus one metadata array', async () => {
    const res = await screenshotTool.execute({
      name: 'responsive',
      tabId: 5,
      devices: ['iphone-se', 'pixel-8'],
      fullPage: false,
      savePng: false,
    } as any);

    expect(res.isError).toBe(false);
    const images = imagesOf(res);
    expect(images).toHaveLength(2);
    for (const image of images) {
      expect(image.mimeType).toBe('image/jpeg');
      expect(image.data).toBe('Q09NUA==');
    }

    const payload = textPayload(res);
    expect(payload).toMatchObject({ success: true, batch: true, count: 2 });
    expect(payload.devices.map((item: any) => item.device)).toEqual(['iphone-se', 'pixel-8']);
    expect(payload.devices[0]).toMatchObject({
      label: 'iPhone SE (2nd/3rd gen)',
      width: 375,
      height: 667,
      imageWidth: 70,
      imageHeight: 140,
    });
    expect(payload).not.toHaveProperty('base64Data');
    expect(JSON.stringify(payload)).not.toContain('Q09NUA==');

    const metrics = commandsFor('Emulation.setDeviceMetricsOverride');
    expect(metrics).toHaveLength(2);
    expect(metrics[0]).toMatchObject({ width: 375, height: 667, mobile: true });
    expect(metrics[1]).toMatchObject({ width: 412, height: 915, mobile: true });
    expect(cdp.detach).toHaveBeenCalledWith(5, 'screenshot-device');
  });

  it('returns images without writing files when savePng is omitted', async () => {
    const res = await screenshotTool.execute({
      name: 'responsive',
      tabId: 5,
      devices: ['iphone-se', 'pixel-8'],
      fullPage: false,
    } as any);

    expect(res.isError).toBe(false);
    expect(imagesOf(res)).toHaveLength(2);
    expect((globalThis as any).chrome.downloads.download).not.toHaveBeenCalled();
    const payload = textPayload(res);
    expect(payload.devices[0]).not.toHaveProperty('fileSaved');
    expect(payload.devices[1]).not.toHaveProperty('fileSaved');
  });

  it('writes one PNG per device with a device suffix when savePng is true', async () => {
    const res = await screenshotTool.execute({
      name: 'responsive',
      tabId: 5,
      devices: ['iphone-se', 'pixel-8'],
      fullPage: false,
      savePng: true,
    } as any);

    expect(res.isError).toBe(false);
    const downloads = (globalThis as any).chrome.downloads.download.mock.calls;
    expect(downloads).toHaveLength(2);
    expect(downloads[0][0].filename).toContain('responsive_iphone-se_');
    expect(downloads[1][0].filename).toContain('responsive_pixel-8_');

    const payload = textPayload(res);
    expect(payload.devices[0]).toMatchObject({ device: 'iphone-se', fileSaved: true });
    expect(payload.devices[1]).toMatchObject({ device: 'pixel-8', fileSaved: true });
  });

  it('rejects more than six presets and mixed device/devices', async () => {
    const tooMany = await screenshotTool.execute({
      name: 'too-many',
      tabId: 5,
      devices: [
        'iphone-se',
        'iphone-14',
        'iphone-15-pro-max',
        'pixel-7',
        'pixel-8',
        'galaxy-s23',
        'ipad-mini',
      ],
      savePng: false,
    } as any);
    expect(tooMany.isError).toBe(true);
    expect((tooMany.content[0] as any).text).toMatch(/at most 6/);

    const mixed = await screenshotTool.execute({
      name: 'mixed',
      tabId: 5,
      device: 'iphone-14',
      devices: ['pixel-8'],
      savePng: false,
    } as any);
    expect(mixed.isError).toBe(true);
    expect((mixed.content[0] as any).text).toMatch(/not both/);
  });
});

describe('chrome_screenshot device restore on error', () => {
  it('restores and detaches when the capture fails', async () => {
    cdp.sendCommand.mockImplementation(async (tabId: number, method: string) => {
      if (method === 'Page.captureScreenshot') throw new Error('capture boom');
      return defaultSendCommand(tabId, method);
    });

    const res = await screenshotTool.execute({
      name: 'fails',
      tabId: 5,
      device: 'iphone-se',
      fullPage: false,
      savePng: false,
    } as any);

    expect(res.isError).toBe(true);
    expect(commandsFor('Emulation.clearDeviceMetricsOverride').length).toBeGreaterThanOrEqual(1);
    const touchCalls = commandsFor('Emulation.setTouchEmulationEnabled');
    expect(touchCalls[touchCalls.length - 1]).toEqual({ enabled: false });
    expect(cdp.detach).toHaveBeenCalledWith(5, 'screenshot-device');
  });

  it('restores after a mid-batch failure', async () => {
    let captures = 0;
    cdp.sendCommand.mockImplementation(async (tabId: number, method: string) => {
      if (method === 'Page.captureScreenshot') {
        captures += 1;
        if (captures === 2) throw new Error('second capture boom');
        return { data: 'QUJD' };
      }
      return defaultSendCommand(tabId, method);
    });

    const res = await screenshotTool.execute({
      name: 'fails-batch',
      tabId: 5,
      devices: ['iphone-se', 'pixel-8'],
      fullPage: false,
      savePng: false,
    } as any);

    expect(res.isError).toBe(true);
    expect(commandsFor('Emulation.clearDeviceMetricsOverride').length).toBeGreaterThanOrEqual(1);
    const touchCalls = commandsFor('Emulation.setTouchEmulationEnabled');
    expect(touchCalls[touchCalls.length - 1]).toEqual({ enabled: false });
    expect(cdp.detach).toHaveBeenCalledWith(5, 'screenshot-device');
  });
});
