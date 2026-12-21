import { beforeEach, describe, expect, it, vi } from 'vitest';

const autoState = vi.hoisted(() => ({
  activeTab: null as number | null,
  stopped: [] as number[],
}));

const cdp = vi.hoisted(() => ({
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  sendCommand: vi.fn(async (_tabId: number, command: string) => {
    if (command === 'Page.getLayoutMetrics') {
      return { layoutViewport: { clientWidth: 4, clientHeight: 4 } };
    }
    if (command === 'Page.captureScreenshot') {
      return { data: 'iVBORw0KGgo=' };
    }
    return {};
  }),
}));

vi.mock('@/utils/cdp-session-manager', () => ({ cdpSessionManager: cdp }));
vi.mock('@/utils/offscreen-manager', () => ({
  offscreenManager: { ensureOffscreenDocument: vi.fn(async () => undefined) },
}));
vi.mock('@/utils/image-utils', () => ({
  createImageBitmapFromUrl: vi.fn(async () => ({ close: vi.fn() })),
}));
vi.mock('@/entrypoints/background/tools/browser/gif-auto-capture', () => ({
  startAutoCapture: vi.fn(async (tabId: number) => {
    autoState.activeTab = tabId;
    return { success: true };
  }),
  stopAutoCapture: vi.fn(async (tabId: number) => {
    autoState.stopped.push(tabId);
    autoState.activeTab = null;
    return {
      success: true,
      gifData: new Uint8Array([1, 2, 3]),
      frameCount: 2,
      durationMs: 10,
      actions: [],
    };
  }),
  isAutoCaptureActive: vi.fn((tabId: number) => autoState.activeTab === tabId),
  getAutoCaptureStatus: vi.fn(() => ({ active: false })),
  captureFrameOnAction: vi.fn(async () => ({ success: true, frameNumber: 1 })),
  captureInitialFrame: vi.fn(async () => ({ success: true })),
}));

import {
  gifRecorderTool,
  handleGifTabRemoved,
} from '@/entrypoints/background/tools/browser/gif-recorder';

class FakeOffscreenCanvas {
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  getContext() {
    return {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: () => ({
        data: new Uint8ClampedArray(this.width * this.height * 4),
      }),
    };
  }
}

function responsePayload(result: any): any {
  return JSON.parse(result.content[0].text);
}

/**
 * The recorder and its auto-capture hook are module singletons; tests use
 * distinct tab ids and stop through the tab-close path so no phantom state
 * leaks between cases.
 */
beforeEach(() => {
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  const chromeMock = (globalThis as any).chrome;
  chromeMock.tabs.get = vi.fn(async (tabId: number) => ({
    id: tabId,
    url: 'https://example.test/',
  }));
  chromeMock.runtime.sendMessage = vi.fn(async () => ({
    success: true,
    gifData: [1, 2, 3],
    byteLength: 3,
  }));
  chromeMock.downloads = {
    download: vi.fn(async () => 11),
    search: vi.fn(async () => []),
  };
  cdp.attach.mockClear();
  cdp.detach.mockClear();
  cdp.sendCommand.mockClear();
  autoState.activeTab = null;
  autoState.stopped = [];
});

describe('GIF recorder tab-close cleanup', () => {
  it('stops auto-capture for a closed tab and lets a new recording start', async () => {
    const started = responsePayload(
      await gifRecorderTool.execute({ action: 'auto_start', tabId: 7 }),
    );
    expect(started.success).toBe(true);
    expect(autoState.activeTab).toBe(7);

    await handleGifTabRemoved(7);

    expect(autoState.stopped).toContain(7);
    expect(autoState.activeTab).toBeNull();

    // The phantom is gone: the same tab can start a fresh recording.
    const restarted = responsePayload(
      await gifRecorderTool.execute({ action: 'auto_start', tabId: 7 }),
    );
    expect(restarted.success).toBe(true);
    expect(autoState.activeTab).toBe(7);
  });

  it('stops fixed-FPS capture, detaches CDP and releases the recorder on tab close', async () => {
    const started = responsePayload(
      await gifRecorderTool.execute({
        action: 'start',
        tabId: 8,
        fps: 5,
        durationMs: 1000,
        maxFrames: 10,
        width: 4,
        height: 4,
        maxColors: 2,
      }),
    );
    expect(started.success).toBe(true);
    expect(cdp.attach).toHaveBeenCalledWith(8, 'gif-recorder');

    await handleGifTabRemoved(8);

    expect(cdp.detach).toHaveBeenCalledWith(8, 'gif-recorder');
    const status = responsePayload(await gifRecorderTool.execute({ action: 'status' }));
    expect(status.isRecording).toBe(false);

    // A closed-tab recording must not block the next start.
    const restarted = responsePayload(
      await gifRecorderTool.execute({
        action: 'start',
        tabId: 9,
        fps: 5,
        durationMs: 1000,
        maxFrames: 10,
        width: 4,
        height: 4,
        maxColors: 2,
      }),
    );
    expect(restarted.success).toBe(true);
    await handleGifTabRemoved(9);
  });
});
