// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clearTechSnapshot: vi.fn(async () => undefined),
  getTechSnapshot: vi.fn(async () => null),
  scanTab: vi.fn(async () => ({ started: true, via: 'test' })),
  loadToolkitSettings: vi.fn(async () => ({ tech: { enabled: true, disabledHosts: [] } })),
  getToolkitSettings: vi.fn(() => ({ tech: { enabled: true, disabledHosts: [] } })),
  saveToolkitSettings: vi.fn(async () => ({})),
  scheduleToolkitApply: vi.fn(async () => ({})),
  getDnrStatus: vi.fn(() => ({})),
  proxyStatus: vi.fn(async () => ({})),
  testProxy: vi.fn(async () => ({})),
  webrtcStatus: vi.fn(async () => ({})),
}));

vi.mock('@/entrypoints/background/toolkit/tech', () => ({
  clearTechSnapshot: mocks.clearTechSnapshot,
  getTechSnapshot: mocks.getTechSnapshot,
  scanTab: mocks.scanTab,
}));
vi.mock('@/entrypoints/background/toolkit/settings', () => ({
  getToolkitSettings: mocks.getToolkitSettings,
  loadToolkitSettings: mocks.loadToolkitSettings,
}));
vi.mock('@/entrypoints/background/toolkit', () => ({
  saveToolkitSettings: mocks.saveToolkitSettings,
  scheduleToolkitApply: mocks.scheduleToolkitApply,
}));
vi.mock('@/entrypoints/background/toolkit/dnr', () => ({
  getDnrStatus: mocks.getDnrStatus,
}));
vi.mock('@/entrypoints/background/toolkit/proxy', () => ({
  proxyStatus: mocks.proxyStatus,
  testProxy: mocks.testProxy,
}));
vi.mock('@/entrypoints/background/toolkit/webrtc', () => ({
  webrtcStatus: mocks.webrtcStatus,
}));

import { detectTechTool } from '@/entrypoints/background/tools/browser/web-toolkit';

describe('chrome_detect_tech action=clear', () => {
  beforeEach(() => {
    mocks.clearTechSnapshot.mockClear();
  });

  it('clears every document-scoped snapshot for the tab', async () => {
    const remove = vi.fn();
    (globalThis as any).chrome = {
      ...(globalThis as any).chrome,
      storage: { ...((globalThis as any).chrome?.storage || {}), session: { remove } },
    };

    const res = await detectTechTool.execute({ action: 'clear', tabId: 42 });

    expect(res.isError).toBe(false);
    expect(mocks.clearTechSnapshot).toHaveBeenCalledWith(42);
    // The document-scoped keys must not be bypassed with a bare tab key.
    expect(remove).not.toHaveBeenCalled();
    expect(JSON.parse((res.content[0] as any).text)).toMatchObject({
      success: true,
      tabId: 42,
      cleared: true,
    });
  });
});
