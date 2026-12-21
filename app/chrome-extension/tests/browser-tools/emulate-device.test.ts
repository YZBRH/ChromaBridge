// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(async (_tabId: number, _method: string, _params?: any) => ({})),
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: mocks.attach,
    detach: mocks.detach,
    sendCommand: mocks.sendCommand,
  },
}));

import { emulateTool } from '../../entrypoints/background/tools/browser/emulate';
import {
  clearEmulationSnapshot,
  getEmulationSnapshot,
} from '../../entrypoints/background/tools/browser/device-emulation';

function installedChrome() {
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url: 'https://example.com/', active: true })),
      query: vi.fn(async () => [{ id: 1, url: 'https://example.com/', active: true }]),
    },
  };
}

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

function callFor(method: string, tabId = 1): any {
  const call = [...mocks.sendCommand.mock.calls]
    .reverse()
    .find(([id, name]) => id === tabId && name === method);
  return call?.[2];
}

beforeEach(() => {
  mocks.sendCommand.mockClear();
  mocks.attach.mockClear();
  mocks.detach.mockClear();
  clearEmulationSnapshot(1);
  installedChrome();
});

describe('chrome_emulate device presets', () => {
  it('applies viewport, DPR, mobile, touch and UA from one id', async () => {
    const res = await emulateTool.execute({ tabId: 1, device: 'iphone-15-pro-max' });
    expect(res.isError).toBe(false);

    expect(callFor('Emulation.setDeviceMetricsOverride')).toEqual({
      width: 430,
      height: 932,
      deviceScaleFactor: 3,
      mobile: true,
    });
    expect(callFor('Emulation.setUserAgentOverride')?.userAgent).toContain('iPhone');
    expect(callFor('Emulation.setTouchEmulationEnabled')).toEqual({
      enabled: true,
      maxTouchPoints: 5,
    });
    expect(body(res).applied.join(' ')).toContain('device=iphone-15-pro-max');
  });

  it('lets explicit viewport and UA fields override the preset', async () => {
    await emulateTool.execute({
      tabId: 1,
      device: 'iphone-14',
      viewport: { width: 400, height: 800, touch: false },
      userAgent: 'Custom/1.0',
    });

    expect(callFor('Emulation.setDeviceMetricsOverride')).toEqual({
      width: 400,
      height: 800,
      deviceScaleFactor: 3,
      mobile: true,
    });
    expect(callFor('Emulation.setUserAgentOverride')).toEqual({ userAgent: 'Custom/1.0' });
    expect(callFor('Emulation.setTouchEmulationEnabled')).toEqual({ enabled: false });
  });

  it('records the applied values for later screenshot restore', async () => {
    await emulateTool.execute({ tabId: 1, device: 'pixel-8' });

    expect(getEmulationSnapshot(1)).toMatchObject({
      viewport: {
        width: 412,
        height: 915,
        deviceScaleFactor: 2.625,
        mobile: true,
      },
      touch: true,
    });
    expect(getEmulationSnapshot(1)?.userAgent).toContain('Pixel 8');
  });

  it('reset clears device metrics, touch and the recorded snapshot', async () => {
    await emulateTool.execute({ tabId: 1, device: 'pixel-7' });
    const res = await emulateTool.execute({ tabId: 1, reset: true });

    expect(body(res).applied).toContain('reset');
    expect(callFor('Emulation.setTouchEmulationEnabled')).toEqual({ enabled: false });
    expect(getEmulationSnapshot(1)).toBeUndefined();
    expect(mocks.detach).toHaveBeenCalledWith(1, 'emulate');
  });

  it('rejects an unknown device id before touching the tab', async () => {
    const res = await emulateTool.execute({ tabId: 1, device: 'iphone-99' });

    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/Unknown device preset/);
    expect(mocks.attach).not.toHaveBeenCalled();
  });
});
