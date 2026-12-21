// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  traceListeners: [] as Array<(source: any, method: string, params?: any) => void>,
  stagedPath: '/tmp/chrome-mcp-uploads/req-test/performance_trace_1.json',
  native: vi.fn(),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: vi.fn(async (tabId: number, method: string) => {
      if (method === 'Tracing.end') {
        // Emulate Chrome delivering tracingComplete after Tracing.end.
        setTimeout(() => {
          for (const listener of mocks.traceListeners) {
            listener({ tabId }, 'Tracing.tracingComplete', {});
          }
        }, 0);
        return {};
      }
      if (method === 'Performance.getMetrics') {
        return { metrics: [{ name: 'Frames', value: 3 }] };
      }
      return {};
    }),
  },
}));
vi.mock('../../entrypoints/background/native-host', () => ({
  callNativeFileOperation: mocks.native,
}));

import {
  performanceAnalyzeInsightTool,
  performanceStartTraceTool,
  performanceStopTraceTool,
} from '../../entrypoints/background/tools/browser/performance';

let downloads: { download: any; search: any };

beforeEach(() => {
  mocks.traceListeners.length = 0;
  mocks.native.mockReset();
  downloads = {
    download: vi.fn(async () => 42),
    search: vi.fn(async () => [
      { filename: '/home/user/Downloads/performance_trace_downloaded.json' },
    ]),
  };
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url: 'https://example.com/', active: true })),
      query: vi.fn(async () => [{ id: 1, url: 'https://example.com/', active: true }]),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    debugger: {
      onEvent: {
        addListener: vi.fn((fn: (source: any, method: string, params?: any) => void) => {
          mocks.traceListeners.push(fn);
        }),
        removeListener: vi.fn(),
      },
    },
    downloads,
  };
  mocks.native.mockImplementation(async (payload: any) => {
    if (payload?.action === 'prepareFile') {
      return { success: true, filePath: mocks.stagedPath };
    }
    if (payload?.action === 'analyzeTrace') {
      return { success: true, summary: { longTasks: 0 }, insight: { ok: true } };
    }
    return { success: true };
  });
});

function parse(result: any): any {
  return JSON.parse((result.content[0] as any).text);
}

describe('performance trace staging', () => {
  it('stages under the uploads root by default and analyzes the staged file', async () => {
    expect((await performanceStartTraceTool.execute({ tabId: 1 })).isError).toBe(false);
    const stopped = await performanceStopTraceTool.execute({ tabId: 1 });
    expect(stopped.isError).toBe(false);
    const payload = parse(stopped);
    expect(payload.saved.analysisPath).toBe(mocks.stagedPath);
    expect(payload.saved.fullPath).toBe(mocks.stagedPath);
    expect(downloads.download).not.toHaveBeenCalled();
    expect(mocks.native).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'prepareFile', base64Data: expect.any(String) }),
      30000,
    );

    const analyzed = await performanceAnalyzeInsightTool.execute({ tabId: 1 });
    expect(analyzed.isError).toBe(false);
    expect(mocks.native).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'analyzeTrace', traceFilePath: mocks.stagedPath }),
      expect.any(Number),
    );
  });

  it('keeps a staged copy for analysis when Downloads is requested', async () => {
    expect((await performanceStartTraceTool.execute({ tabId: 2 })).isError).toBe(false);
    const stopped = await performanceStopTraceTool.execute({ tabId: 2, saveToDownloads: true });
    expect(stopped.isError).toBe(false);
    const payload = parse(stopped);
    expect(downloads.download).toHaveBeenCalled();
    expect(payload.saved.analysisPath).toBe(mocks.stagedPath);
    expect(payload.saved.fullPath).toBe('/home/user/Downloads/performance_trace_downloaded.json');

    await performanceAnalyzeInsightTool.execute({ tabId: 2 });
    expect(mocks.native).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'analyzeTrace', traceFilePath: mocks.stagedPath }),
      expect.any(Number),
    );
  });
});
