// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clickExecute: vi.fn(),
  fillExecute: vi.fn(),
  keyboardExecute: vi.fn(),
  screenshotExecute: vi.fn(),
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

import { computerTool } from '../../entrypoints/background/tools/browser/computer';

const okResult = () => ({
  content: [{ type: 'text' as const, text: '{"success":true}' }],
  isError: false,
});

let chromeMock: any;

beforeEach(() => {
  mocks.clickExecute.mockReset().mockResolvedValue(okResult());
  mocks.fillExecute.mockReset().mockResolvedValue(okResult());
  mocks.keyboardExecute.mockReset().mockResolvedValue(okResult());
  mocks.screenshotExecute.mockReset().mockResolvedValue(okResult());

  chromeMock = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 9,
        active: false,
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
    debugger: {
      attach: vi.fn().mockResolvedValue(undefined),
      detach: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn().mockResolvedValue({}),
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), remove: vi.fn() },
    },
    runtime: { id: 'test-extension-id' },
  };
  (globalThis as any).chrome = chromeMock;
});

describe('chrome_computer tab targeting', () => {
  it('forwards the requested tab to ref clicks (two tabs available)', async () => {
    const res = await computerTool.execute({
      action: 'left_click',
      ref: 'ref_1',
      tabId: 2,
      windowId: 9,
    });

    expect(res.isError).toBe(false);
    expect(chromeMock.tabs.query).not.toHaveBeenCalled();
    expect(mocks.clickExecute).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'ref_1', tabId: 2, windowId: 9 }),
    );
  });

  it('forwards the requested tab to coordinate clicks', async () => {
    await computerTool.execute({
      action: 'left_click',
      coordinates: { x: 10, y: 20 },
      tabId: 2,
    });

    expect(mocks.clickExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        coordinates: { x: 10, y: 20 },
        tabId: 2,
        windowId: 9,
      }),
    );
  });

  it('forwards the requested tab to fill calls', async () => {
    await computerTool.execute({
      action: 'fill',
      ref: 'ref_2',
      value: 'hello',
      tabId: 2,
    });

    expect(mocks.fillExecute).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'ref_2', value: 'hello', tabId: 2, windowId: 9 }),
    );
  });

  it('forwards the requested tab to fill_form calls', async () => {
    await computerTool.execute({
      action: 'fill_form',
      elements: [
        { ref: 'ref_a', value: 'a' },
        { ref: 'ref_b', value: 'b' },
      ] as any,
      tabId: 2,
    });

    expect(mocks.fillExecute).toHaveBeenCalledTimes(2);
    for (const call of mocks.fillExecute.mock.calls) {
      expect(call[0]).toEqual(expect.objectContaining({ tabId: 2, windowId: 9 }));
    }
  });

  it('captures the requested tab for action=screenshot without saving a file', async () => {
    await computerTool.execute({ action: 'screenshot', tabId: 2, windowId: 9 });

    expect(mocks.screenshotExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        storeBase64: true,
        fullPage: false,
        savePng: false,
        tabId: 2,
        windowId: 9,
      }),
    );
  });

  it('type fallback forwards the tab and keeps text as one insertText token', async () => {
    chromeMock.debugger.sendCommand.mockRejectedValue(new Error('cdp unavailable'));

    const res = await computerTool.execute({ action: 'type', text: 'hello world', tabId: 2 });

    expect(res.isError).toBe(false);
    expect(mocks.keyboardExecute).toHaveBeenCalledWith(
      expect.objectContaining({ keys: 'hello world', literal: true, tabId: 2, windowId: 9 }),
    );
  });

  it('does not silently retarget the active tab when an explicit tab is missing', async () => {
    chromeMock.tabs.get.mockRejectedValue(new Error('No tab with id: 404'));

    const res = await computerTool.execute({ action: 'left_click', ref: 'ref_1', tabId: 404 });

    expect(res.isError).toBe(true);
    expect(res.content[0]).toEqual(expect.objectContaining({ type: 'text' }));
    expect((res.content[0] as any).text).toMatch(/Tab not found: 404/);
    expect(mocks.clickExecute).not.toHaveBeenCalled();
    expect(chromeMock.tabs.query).not.toHaveBeenCalled();
  });
});

describe('chrome_computer frameId targeting', () => {
  it('forwards frameId to ref clicks, fills and frame-local hover messages', async () => {
    chromeMock.tabs.sendMessage.mockImplementation(async (_tabId: number, message: any) => {
      if (String(message?.action || '').endsWith('_ping')) return { status: 'pong' };
      if (message?.action === 'dispatchHoverForRef') {
        return { success: true, target: { tagName: 'BUTTON', id: 'go', text: 'Go' } };
      }
      return { success: true };
    });

    await computerTool.execute({
      action: 'left_click',
      ref: 'ref_1',
      tabId: 2,
      frameId: 9,
    });
    expect(mocks.clickExecute).toHaveBeenCalledWith(
      expect.objectContaining({ ref: 'ref_1', frameId: 9, tabId: 2 }),
    );

    await computerTool.execute({
      action: 'fill',
      selector: '#q',
      value: 'hello',
      tabId: 2,
      frameId: 9,
    });
    expect(mocks.fillExecute).toHaveBeenCalledWith(
      expect.objectContaining({ selector: '#q', value: 'hello', frameId: 9, tabId: 2 }),
    );

    const hover = await computerTool.execute({
      action: 'hover',
      ref: 'ref_2',
      tabId: 2,
      frameId: 9,
    });
    expect(hover.isError).toBe(false);
    const hoverPayload = JSON.parse((hover.content[0] as any).text);
    expect(hoverPayload).toMatchObject({
      success: true,
      action: 'hover',
      frameId: 9,
      transport: 'dom-frame',
    });
    const dispatchCall = chromeMock.tabs.sendMessage.mock.calls.find(
      (call: any[]) => call[1]?.action === 'dispatchHoverForRef',
    );
    expect(dispatchCall?.[1]).toMatchObject({ action: 'dispatchHoverForRef', ref: 'ref_2' });
    expect(dispatchCall?.[2]).toEqual({ frameId: 9 });
  });
});
