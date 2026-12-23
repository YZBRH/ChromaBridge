// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const keepalive = vi.hoisted(() => ({
  acquire: vi.fn(),
  releases: [] as Array<ReturnType<typeof vi.fn>>,
}));

vi.mock('@/entrypoints/background/keepalive-manager', () => ({
  acquireKeepalive: keepalive.acquire,
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async () => ({})),
    withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
  },
}));

import { networkCaptureTool } from '../../entrypoints/background/tools/browser/network-capture';
import {
  networkCaptureStartTool,
  networkCaptureStopTool,
} from '../../entrypoints/background/tools/browser/network-capture-web-request';
import { networkDebuggerStartTool } from '../../entrypoints/background/tools/browser/network-capture-debugger';

const captureOptions = {
  maxCaptureTime: 0,
  inactivityTimeout: 0,
  includeStatic: false,
};

function toolText(result: any): string {
  return result?.content?.[0]?.text ?? '';
}

beforeEach(() => {
  keepalive.releases.length = 0;
  keepalive.acquire.mockReset();
  keepalive.acquire.mockImplementation(() => {
    const release = vi.fn();
    keepalive.releases.push(release);
    return release;
  });

  networkCaptureStartTool.captureData.clear();
  (networkDebuggerStartTool as any).captureData.clear();

  // Make sure the listener events our tools touch exist even though the global
  // test setup only stubs a subset of chrome.webRequest.
  const wr = chrome.webRequest as any;
  for (const event of [
    'onBeforeRequest',
    'onSendHeaders',
    'onHeadersReceived',
    'onCompleted',
    'onErrorOccurred',
  ]) {
    if (!wr[event]) {
      wr[event] = { addListener: vi.fn(), removeListener: vi.fn() };
    }
  }

  (chrome.tabs.get as any).mockImplementation(async (id: number) => ({
    id,
    url: 'https://example.com/',
    title: 'Example',
  }));
});

describe('network capture keepalive', () => {
  it('holds one webRequest keepalive across tabs and releases after the last stop', async () => {
    const startTool = networkCaptureStartTool as any;

    await startTool.startCaptureForTab(101, captureOptions);
    expect(keepalive.acquire).toHaveBeenCalledTimes(1);
    expect(keepalive.acquire).toHaveBeenCalledWith('network-capture:webRequest');
    expect(keepalive.releases).toHaveLength(1);

    await startTool.startCaptureForTab(102, captureOptions);
    // A second capture shares the existing reference, it does not acquire again.
    expect(keepalive.acquire).toHaveBeenCalledTimes(1);

    await networkCaptureStartTool.stopCapture(101);
    // One capture remains: the keepalive must stay held.
    expect(keepalive.releases[0]).not.toHaveBeenCalled();

    await networkCaptureStartTool.stopCapture(102);
    expect(keepalive.releases[0]).toHaveBeenCalledTimes(1);
  });

  it('releases the keepalive when webRequest startup fails before captureData exists', async () => {
    (chrome.tabs.get as any).mockRejectedValueOnce(new Error('tab gone'));
    const startTool = networkCaptureStartTool as any;

    await expect(startTool.startCaptureForTab(103, captureOptions)).rejects.toThrow('tab gone');

    expect(keepalive.acquire).toHaveBeenCalledTimes(1);
    expect(keepalive.releases[0]).toHaveBeenCalledTimes(1);
  });

  it('holds and releases a debugger keepalive for its capture lifecycle', async () => {
    const startTool = networkDebuggerStartTool as any;

    await startTool.startCaptureForTab(201, captureOptions);
    expect(keepalive.acquire).toHaveBeenCalledWith('network-capture:debugger');
    expect(keepalive.releases).toHaveLength(1);

    await networkDebuggerStartTool.stopCapture(201, false);
    expect(keepalive.releases[0]).toHaveBeenCalledTimes(1);
  });
});

describe('network capture start/stop serialization', () => {
  it('never activates both backends when two starts race', async () => {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let markStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const webExecute = vi.spyOn(networkCaptureStartTool, 'execute').mockImplementation(async () => {
      markStarted();
      await gate;
      networkCaptureStartTool.captureData.set(301, {
        tabId: 301,
        tabUrl: 'https://example.com/',
        tabTitle: 'Example',
        startTime: Date.now(),
        requests: {},
        maxCaptureTime: 0,
        inactivityTimeout: 0,
        includeStatic: false,
      } as any);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, tabId: 301 }) }],
        isError: false,
      };
    });
    const debugExecute = vi
      .spyOn(networkDebuggerStartTool, 'execute')
      .mockImplementation(async () => {
        (networkDebuggerStartTool as any).captureData.set(302, { requests: {} });
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: true, tabId: 302 }) }],
          isError: false,
        };
      });

    const first = networkCaptureTool.execute({ action: 'start', tabId: 301 });
    await firstStarted;

    // Second start arrives while the first is still awaiting its backend.
    const second = networkCaptureTool.execute({
      action: 'start',
      tabId: 302,
      needResponseBody: true,
    });
    // Give the second call time to (incorrectly) run its check.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(debugExecute).not.toHaveBeenCalled();

    openGate();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(webExecute).toHaveBeenCalledTimes(1);
    expect(debugExecute).not.toHaveBeenCalled();
    expect((firstResult as any).isError).toBeFalsy();
    expect((secondResult as any).isError).toBe(true);
    expect(toolText(secondResult)).toMatch(/already active in webRequest mode/);

    expect(networkCaptureStartTool.captureData.size).toBe(1);
    expect((networkDebuggerStartTool as any).captureData.size).toBe(0);
  });

  it('serializes stop behind an in-flight start', async () => {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let markStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    vi.spyOn(networkCaptureStartTool, 'execute').mockImplementation(async () => {
      markStarted();
      await gate;
      networkCaptureStartTool.captureData.set(303, {
        tabId: 303,
        tabUrl: 'https://example.com/',
        tabTitle: 'Example',
        startTime: Date.now(),
        requests: {},
        maxCaptureTime: 0,
        inactivityTimeout: 0,
        includeStatic: false,
      } as any);
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, tabId: 303 }) }],
        isError: false,
      };
    });
    const stopSpy = vi.spyOn(networkCaptureStopTool, 'execute').mockImplementation(async () => {
      networkCaptureStartTool.captureData.clear();
      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, requestCount: 0 }) }],
        isError: false,
      };
    });

    const startPromise = networkCaptureTool.execute({ action: 'start', tabId: 303 });
    await firstStarted;
    const stopPromise = networkCaptureTool.execute({ action: 'stop' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Stop must not run while the start operation holds the chain.
    expect(stopSpy).not.toHaveBeenCalled();

    openGate();
    await startPromise;
    const stopResult = await stopPromise;

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect((stopResult as any).isError).toBeFalsy();
    expect(networkCaptureStartTool.captureData.size).toBe(0);
  });
});

describe('network capture backend selection for WebSocket options', () => {
  it('routes analyze_ws/fullFrames/ws options to the debugger backend', async () => {
    const variants = [
      { includeWebSockets: true },
      { analyze_ws: true },
      { fullFrames: true },
      { ws_analysis_filter: 'x' },
      { ws_analysis_limit: 10 },
      { maxFrameBytes: 1024 },
      { maxTotalFrameBytes: 4096 },
    ];
    for (const extra of variants) {
      const webExec = vi.spyOn(networkCaptureStartTool, 'execute').mockResolvedValue({
        content: [{ type: 'text', text: JSON.stringify({ success: true }) }],
        isError: false,
      });
      const debugExec = vi.spyOn(networkDebuggerStartTool, 'execute').mockResolvedValue({
        content: [{ type: 'text', text: JSON.stringify({ success: true, tabId: 401 }) }],
        isError: false,
      });
      const res = await networkCaptureTool.execute({ action: 'start', tabId: 401, ...extra });
      expect(webExec).not.toHaveBeenCalled();
      expect(debugExec).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(toolText(res));
      expect(payload.success).toBe(true);
      expect(payload.backend).toBe('debugger');
      webExec.mockRestore();
      debugExec.mockRestore();
    }
  });

  it('keeps the webRequest backend when only needResponseBody is omitted', async () => {
    const webExec = vi.spyOn(networkCaptureStartTool, 'execute').mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify({ success: true }) }],
      isError: false,
    });
    const debugExec = vi.spyOn(networkDebuggerStartTool, 'execute');
    const res = await networkCaptureTool.execute({ action: 'start', tabId: 402 });
    expect(webExec).toHaveBeenCalledTimes(1);
    expect(debugExec).not.toHaveBeenCalled();
    expect(JSON.parse(toolText(res)).backend).toBe('webRequest');
    webExec.mockRestore();
    debugExec.mockRestore();
  });

  it('warns when stop requests WebSocket options on a webRequest capture', async () => {
    networkCaptureStartTool.captureData.set(410, {
      tabId: 410,
      tabUrl: 'https://example.com/',
      tabTitle: 'Example',
      startTime: Date.now(),
      requests: {},
      maxCaptureTime: 0,
      inactivityTimeout: 0,
      includeStatic: false,
    } as any);
    const stopSpy = vi.spyOn(networkCaptureStopTool, 'execute').mockResolvedValue({
      content: [
        { type: 'text', text: JSON.stringify({ success: true, tabId: 410, requestCount: 0 }) },
      ],
      isError: false,
    });
    const res = await networkCaptureTool.execute({
      action: 'stop',
      tabId: 410,
      analyze_ws: true,
    });
    expect(stopSpy).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(toolText(res));
    expect(payload.backend).toBe('webRequest');
    expect(payload.warnings?.[0]).toMatch(/debugger backend/);
    stopSpy.mockRestore();
  });
});
