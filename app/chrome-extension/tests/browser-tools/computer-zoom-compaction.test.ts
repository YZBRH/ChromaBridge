// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clickExecute: vi.fn(),
  fillExecute: vi.fn(),
  keyboardExecute: vi.fn(),
  screenshotExecute: vi.fn(),
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  sendCommand: vi.fn(async (_tabId: number, method: string) => {
    if (method === 'Page.getLayoutMetrics') {
      return {
        layoutViewport: { clientWidth: 800, clientHeight: 600, pageX: 0, pageY: 0 },
      };
    }
    if (method === 'Page.captureScreenshot') {
      return { data: 'Wk9PTQ==' };
    }
    return {};
  }),
}));

vi.mock('../../entrypoints/background/tools/browser/interaction', () => ({
  clickTool: { execute: mocks.clickExecute },
  fillTool: { execute: mocks.fillExecute },
}));

vi.mock('../../entrypoints/background/tools/browser/keyboard', () => ({
  keyboardTool: { execute: mocks.keyboardExecute },
}));

vi.mock('../../entrypoints/background/tools/browser/screenshot', () => ({
  screenshotTool: { execute: mocks.screenshotExecute },
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: mocks.attach,
    detach: mocks.detach,
    sendCommand: mocks.sendCommand,
    withSession: vi.fn(),
  },
}));

import { computerTool } from '../../entrypoints/background/tools/browser/computer';

beforeEach(() => {
  mocks.clickExecute.mockReset().mockResolvedValue({
    content: [{ type: 'text', text: '{"success":true}' }],
    isError: false,
  });
  mocks.fillExecute.mockReset().mockResolvedValue({
    content: [{ type: 'text', text: '{"success":true}' }],
    isError: false,
  });
  mocks.keyboardExecute.mockReset().mockResolvedValue({
    content: [{ type: 'text', text: '{"success":true}' }],
    isError: false,
  });
  mocks.screenshotExecute.mockReset().mockResolvedValue({
    content: [{ type: 'text', text: '{"success":true}' }],
    isError: false,
  });
  delete process.env.CHROME_MCP_LEGACY_BASE64_TEXT;

  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 9,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn().mockResolvedValue([]),
      sendMessage: vi.fn().mockResolvedValue({ status: 'pong' }),
      captureVisibleTab: vi.fn().mockResolvedValue('data:image/png;base64,'),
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
});

describe('chrome_computer screenshot compaction', () => {
  it('does not ask the screenshot tool for a duplicate text copy', async () => {
    await computerTool.execute({ action: 'screenshot', tabId: 5, windowId: 9 });

    expect(mocks.screenshotExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        storeBase64: true,
        savePng: false,
        tabId: 5,
        includeTextBase64: false,
      }),
    );
  });

  it('action=zoom returns an image block plus metadata without base64Data', async () => {
    const res = await computerTool.execute({
      action: 'zoom',
      region: { x0: 10, y0: 10, x1: 110, y1: 60 },
      tabId: 5,
    });

    expect(res.isError).toBe(false);
    const image = res.content.find((c: any) => c.type === 'image') as any;
    expect(image).toMatchObject({ type: 'image', mimeType: 'image/png', data: 'Wk9PTQ==' });

    const payload = JSON.parse((res.content.find((c: any) => c.type === 'text') as any).text);
    expect(payload).toMatchObject({
      success: true,
      action: 'zoom',
      mimeType: 'image/png',
      width: 100,
      height: 50,
      region: { x0: 10, y0: 10, x1: 110, y1: 60 },
      base64Bytes: 4,
    });
    expect(payload).not.toHaveProperty('base64Data');
  });

  it('action=zoom honors includeTextBase64', async () => {
    const res = await computerTool.execute({
      action: 'zoom',
      region: { x0: 10, y0: 10, x1: 110, y1: 60 },
      tabId: 5,
      includeTextBase64: true,
    });

    const image = res.content.find((c: any) => c.type === 'image') as any;
    const payload = JSON.parse((res.content.find((c: any) => c.type === 'text') as any).text);
    expect(payload.base64Data).toBe(image.data);
  });
});
