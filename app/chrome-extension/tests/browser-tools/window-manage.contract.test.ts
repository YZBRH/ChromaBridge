// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { windowManageTool } from '../../entrypoints/background/tools/browser/window-manage';

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

interface WindowsMock {
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
  getLastFocused: ReturnType<typeof vi.fn>;
}

let windows: WindowsMock;

function windowSummary(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    state: 'normal',
    focused: false,
    left: 0,
    top: 0,
    width: 1200,
    height: 800,
    tabs: [{ id: id * 10, url: `https://example.com/${id}` }],
    ...overrides,
  };
}

beforeEach(() => {
  windows = {
    create: vi.fn(async (info: any) => windowSummary(50, { focused: info.focused })),
    update: vi.fn(async (id: number, info: any) =>
      windowSummary(id, {
        state: info.state ?? 'normal',
        focused: info.focused ?? false,
      }),
    ),
    remove: vi.fn(async () => undefined),
    getLastFocused: vi.fn(async () => windowSummary(9, { focused: true })),
  };
  (globalThis as any).chrome = { windows };
});

describe('chrome_window validation', () => {
  it('rejects an unknown action', async () => {
    const res = await windowManageTool.execute({ action: 'bogus' as any });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/action must be one of/);
  });

  it('requires windowId for every non-create action', async () => {
    const res = await windowManageTool.execute({ action: 'close' });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/windowId is required/);
    expect(windows.remove).not.toHaveBeenCalled();
  });
});

describe('chrome_window create', () => {
  it('stays silent by default and forwards geometry', async () => {
    const payload = body(
      await windowManageTool.execute({
        action: 'create',
        url: 'https://example.com/new',
        width: 640,
        height: 480,
        left: 10,
        top: 20,
      }),
    );

    expect(payload.success).toBe(true);
    expect(windows.create).toHaveBeenCalledWith({
      url: 'https://example.com/new',
      width: 640,
      height: 480,
      left: 10,
      top: 20,
      focused: false,
      type: 'normal',
    });
    expect(payload.window).toMatchObject({
      windowId: 50,
      tabs: [{ tabId: 500, url: 'https://example.com/50' }],
    });
  });

  it('focuses only when takeover/focused is requested', async () => {
    await windowManageTool.execute({ action: 'create', takeover: true });
    expect(windows.create.mock.calls.at(-1)?.[0].focused).toBe(true);

    await windowManageTool.execute({ action: 'create', takeover: false, focused: true });
    expect(windows.create.mock.calls.at(-1)?.[0].focused).toBe(true);
  });
});

describe('chrome_window focus policy', () => {
  it('refuses to focus a window without takeover', async () => {
    const res = await windowManageTool.execute({ action: 'focus', windowId: 3 });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/takeover:true/);
    expect(windows.update).not.toHaveBeenCalled();
  });

  it('focuses with takeover and summarizes the window', async () => {
    const payload = body(
      await windowManageTool.execute({ action: 'focus', windowId: 3, takeover: true }),
    );
    expect(windows.update).toHaveBeenCalledWith(3, { focused: true });
    expect(payload.window.windowId).toBe(3);
  });
});

describe('chrome_window close and state changes', () => {
  it('closes a window', async () => {
    const payload = body(await windowManageTool.execute({ action: 'close', windowId: 4 }));
    expect(windows.remove).toHaveBeenCalledWith(4);
    expect(payload).toEqual({ success: true, closed: 4 });
  });

  it('minimize/maximize restore the previously focused window in silent mode', async () => {
    const minimized = body(await windowManageTool.execute({ action: 'minimize', windowId: 5 }));
    expect(windows.update).toHaveBeenNthCalledWith(1, 5, { state: 'minimized' });
    expect(windows.update).toHaveBeenNthCalledWith(2, 9, { focused: true });
    expect(minimized.focusRestored).toBe(true);

    windows.update.mockClear();
    windows.getLastFocused.mockClear();
    const maximized = body(
      await windowManageTool.execute({ action: 'maximize', windowId: 5, takeover: true }),
    );
    expect(windows.update).toHaveBeenCalledWith(5, { state: 'maximized' });
    expect(windows.getLastFocused).not.toHaveBeenCalled();
    expect(maximized.focusRestored).toBe(false);
  });

  it('does not restore focus when the target is already last focused', async () => {
    windows.getLastFocused.mockResolvedValueOnce(windowSummary(5, { focused: true }));
    const payload = body(await windowManageTool.execute({ action: 'restore', windowId: 5 }));
    expect(windows.update).toHaveBeenCalledTimes(1);
    expect(windows.update).toHaveBeenCalledWith(5, { state: 'normal' });
    expect(payload.focusRestored).toBe(false);
  });

  it('survives getLastFocused and focus-restore failures', async () => {
    windows.getLastFocused.mockRejectedValueOnce(new Error('no focused window'));
    const payload = body(
      await windowManageTool.execute({ action: 'restore', windowId: 6, state: 'fullscreen' }),
    );
    expect(windows.update).toHaveBeenCalledWith(6, { state: 'fullscreen' });
    expect(payload.focusRestored).toBe(false);

    windows.update
      .mockImplementationOnce(async (id: number) => windowSummary(id))
      .mockRejectedValueOnce(new Error('gone'));
    const second = body(await windowManageTool.execute({ action: 'minimize', windowId: 6 }));
    expect(second.success).toBe(true);
    expect(second.focusRestored).toBe(false);
  });
});

describe('chrome_window resize and move', () => {
  it('forwards only provided geometry fields', async () => {
    const payload = body(
      await windowManageTool.execute({
        action: 'resize',
        windowId: 7,
        width: 800,
        left: 30,
        state: 'normal',
      }),
    );
    expect(windows.update).toHaveBeenNthCalledWith(1, 7, {
      width: 800,
      left: 30,
      state: 'normal',
    });
    expect(payload.window.windowId).toBe(7);
  });

  it('move with no coordinates sends an empty update', async () => {
    await windowManageTool.execute({ action: 'move', windowId: 8 });
    expect(windows.update).toHaveBeenNthCalledWith(1, 8, {});
  });

  it('returns an actionable error when chrome.windows.update fails', async () => {
    windows.update.mockRejectedValueOnce(new Error('Invalid window id'));
    const res = await windowManageTool.execute({ action: 'resize', windowId: 8, width: 1 });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/Window operation failed: Invalid window id/);
  });
});
