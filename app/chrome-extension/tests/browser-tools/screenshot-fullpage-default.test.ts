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

const VIEWPORT_B64 = 'VklFV1BPUlQ='; // VIEWPORT
const FULL_B64 = 'RlVMTFBBR0U='; // FULLPAGE
const ELEMENT_B64 = 'RUxFTUVOVA=='; // ELEMENT

const imageMocks = vi.hoisted(() => ({
  createImageBitmapFromUrl: vi.fn(async () => ({ width: 100, height: 50, close: vi.fn() })),
  cropAndResizeImage: vi.fn(async () => ({ canvas: true })),
  canvasToDataURL: vi.fn(() => 'data:image/png;base64,QUJD'),
  stitchImages: vi.fn(),
  compressBase64Image: vi.fn(async () => ({
    base64: 'Q09NUA==',
    mimeType: 'image/jpeg',
    width: 70,
    height: 35,
  })),
  resizeAndEncodeImage: vi.fn(async () => ({
    base64: 'QUJD',
    mimeType: 'image/png',
    width: 100,
    height: 50,
  })),
  readImageDimensions: vi.fn((input: string) => {
    const base64 = input.startsWith('data:') ? input.slice(input.indexOf(',') + 1) : input;
    if (base64 === VIEWPORT_B64) return { width: 800, height: 600, format: 'png' };
    if (base64 === FULL_B64) return { width: 1200, height: 4000, format: 'png' };
    if (base64 === ELEMENT_B64) return { width: 300, height: 150, format: 'png' };
    return null;
  }),
}));

vi.mock('../../utils/image-utils', () => imageMocks);

import { screenshotTool } from '../../entrypoints/background/tools/browser/screenshot';

/** Mutable page geometry for the CDP mock. */
const layout = {
  viewportW: 800,
  viewportH: 600,
  contentW: 1200,
  contentH: 4000,
  dpr: 1,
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
      captureVisibleTab: vi.fn(async () => 'data:image/png;base64,VklFV1BPUlQ='),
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

async function defaultSendCommand(_tabId: number, method: string, params?: any) {
  if (method === 'Page.getLayoutMetrics') {
    return {
      cssLayoutViewport: {
        clientWidth: layout.viewportW,
        clientHeight: layout.viewportH,
        pageX: 0,
        pageY: 0,
      },
      cssContentSize: { width: layout.contentW, height: layout.contentH },
    };
  }
  if (method === 'Runtime.evaluate') {
    const expression = String(params?.expression || '');
    if (expression.includes('document.querySelector')) {
      return {
        result: {
          value: { pageX: 10, pageY: 20, width: 300, height: 150, devicePixelRatio: 1 },
        },
      };
    }
    if (expression.includes('devicePixelRatio')) {
      return { result: { value: layout.dpr } };
    }
    return { result: { value: 1 } };
  }
  if (method === 'Page.captureScreenshot') {
    if (!params?.clip) return { data: VIEWPORT_B64 };
    if (params.clip.width === 300 && params.clip.height === 150) return { data: ELEMENT_B64 };
    return { data: FULL_B64 };
  }
  return {};
}

async function runScreenshot(args: Record<string, unknown> = {}) {
  return screenshotTool.execute({
    name: 'defaults',
    tabId: 5,
    savePng: false,
    storeBase64: false,
    ...args,
  } as any);
}

function captureCalls(): any[] {
  return cdp.sendCommand.mock.calls
    .filter(([id, method]) => id === 5 && method === 'Page.captureScreenshot')
    .map(([, , params]) => params);
}

function textPayload(res: any): any {
  return JSON.parse(res.content.find((item: any) => item.type === 'text').text);
}

beforeEach(() => {
  cdp.sendCommand.mockReset();
  cdp.sendCommand.mockImplementation(defaultSendCommand);
  cdp.withSession.mockClear();
  cdp.hasOwner.mockClear();
  layout.viewportW = 800;
  layout.viewportH = 600;
  layout.contentW = 1200;
  layout.contentH = 4000;
  layout.dpr = 1;
  installChromeMock();
});

describe('chrome_screenshot fullPage default', () => {
  it('captures only the viewport when fullPage is omitted', async () => {
    const res = await runScreenshot();

    expect(res.isError).toBe(false);
    const calls = captureCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].captureBeyondViewport).toBe(false);
    expect(calls[0].clip).toBeUndefined();

    const payload = textPayload(res);
    expect(payload).toMatchObject({ imageWidth: 800, imageHeight: 600 });
  });

  it('captures the full page when fullPage is explicitly true', async () => {
    const res = await runScreenshot({ fullPage: true });

    expect(res.isError).toBe(false);
    const calls = captureCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0].captureBeyondViewport).toBe(true);
    expect(calls[0].clip).toEqual({ x: 0, y: 0, width: 1200, height: 4000, scale: 1 });

    const payload = textPayload(res);
    expect(payload).toMatchObject({ imageWidth: 1200, imageHeight: 4000 });
  });

  it('lets the selector win when selector and fullPage are both set', async () => {
    const res = await runScreenshot({ selector: '#hero', fullPage: true });

    expect(res.isError).toBe(false);
    const calls = captureCalls();
    expect(calls).toHaveLength(1);
    // Element clip, not the 1200x4000 document clip.
    expect(calls[0].clip).toEqual({ x: 10, y: 20, width: 300, height: 150, scale: 1 });

    const payload = textPayload(res);
    expect(payload).toMatchObject({ imageWidth: 300, imageHeight: 150 });
  });

  it('caps full-page height at the canvas-safe limit, honouring DPR', async () => {
    layout.contentH = 40000;
    layout.dpr = 2;

    const res = await runScreenshot({ fullPage: true });

    expect(res.isError).toBe(false);
    const call = captureCalls()[0];
    expect(call.captureBeyondViewport).toBe(true);
    // 16384 device px / DPR 2 = 8192 CSS px.
    expect(call.clip.height).toBe(8192);
    expect(call.clip.height * layout.dpr).toBeLessThanOrEqual(16384);
  });

  it('still honours a smaller maxHeight below the canvas cap', async () => {
    layout.contentH = 40000;

    const res = await runScreenshot({ fullPage: true, maxHeight: 5000 });

    expect(res.isError).toBe(false);
    const call = captureCalls()[0];
    expect(call.clip.height).toBe(5000);
  });
});
