import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cdp = vi.hoisted(() => ({
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  sendCommand: vi.fn(),
}));

vi.mock('@/utils/cdp-session-manager', () => ({ cdpSessionManager: cdp }));
vi.mock('@/utils/offscreen-manager', () => ({
  offscreenManager: { ensureOffscreenDocument: vi.fn(async () => undefined) },
}));
vi.mock('@/utils/image-utils', () => ({
  createImageBitmapFromUrl: vi.fn(async () => ({ close: vi.fn() })),
}));

import {
  AUTO_CAPTURE_STOP_TIMEOUT_MS,
  captureFrameOnAction,
  isAutoCaptureActive,
  startAutoCapture,
  stopAutoCapture,
} from '@/entrypoints/background/tools/browser/gif-auto-capture';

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
      getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
    };
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  (globalThis as any).chrome.runtime.sendMessage = vi.fn(async () => ({
    success: true,
    gifData: [1, 2, 3],
    byteLength: 3,
  }));
  cdp.attach.mockClear();
  cdp.detach.mockClear();
  cdp.sendCommand.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GIF auto-capture stop deadline', () => {
  it('bounds stop when a frame capture never settles, then allows a new recording', async () => {
    cdp.sendCommand.mockImplementation(() => new Promise(() => undefined));

    const started = await startAutoCapture(7101, { width: 4, height: 4 });
    expect(started.success).toBe(true);

    // Fire a capture whose CDP command never resolves.
    void captureFrameOnAction(7101, undefined, true);
    expect(isAutoCaptureActive(7101)).toBe(true);

    let settled = false;
    const stopPromise = stopAutoCapture(7101).then((result) => {
      settled = true;
      return result;
    });

    // Stop must remain pending until the bound, then resolve anyway.
    await vi.advanceTimersByTimeAsync(AUTO_CAPTURE_STOP_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const result = await stopPromise;

    expect(settled).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toBe('No frames captured');
    // State and CDP session are always released, even with a hung frame.
    expect(isAutoCaptureActive(7101)).toBe(false);
    expect(cdp.detach).toHaveBeenCalledWith(7101, 'gif-auto-capture');

    // A fresh recording on the same tab must start (no phantom state).
    const restarted = await startAutoCapture(7101, { width: 4, height: 4 });
    expect(restarted.success).toBe(true);
    await stopAutoCapture(7101);
  });

  it('does not wait for a pending capture when it settles before the bound', async () => {
    let resolveScreenshot!: (value: unknown) => void;
    cdp.sendCommand.mockImplementation((_tabId: number, method: string) => {
      if (method === 'Page.getLayoutMetrics') {
        return Promise.resolve({ layoutViewport: { clientWidth: 4, clientHeight: 4 } });
      }
      return new Promise((resolve) => {
        resolveScreenshot = resolve;
      });
    });

    await startAutoCapture(7102, { width: 4, height: 4 });
    const capture = captureFrameOnAction(7102, undefined, true);

    const stopPromise = stopAutoCapture(7102);
    await vi.advanceTimersByTimeAsync(10);
    resolveScreenshot({ data: 'iVBORw0KGgo=' });

    const [captureResult, stopResult] = await Promise.all([capture, stopPromise]);
    expect(captureResult.success).toBe(true);
    expect(stopResult.success).toBe(true);
    expect(stopResult.frameCount).toBe(1);
    expect(isAutoCaptureActive(7102)).toBe(false);
  });
});
