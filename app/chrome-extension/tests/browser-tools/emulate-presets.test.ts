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

import {
  CPU_PROFILES,
  NETWORK_PROFILES,
  emulateTool,
  resolveNetworkConditions,
} from '../../entrypoints/background/tools/browser/emulate';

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
  installedChrome();
});

describe('chrome_emulate network profiles', () => {
  it('maps slow3g to CDP network conditions', async () => {
    const res = await emulateTool.execute({ tabId: 1, networkProfile: 'slow3g' });
    expect(body(res).success).toBe(true);

    const conditions = callFor('Network.emulateNetworkConditions');
    expect(conditions).toEqual({
      offline: false,
      latency: 400,
      downloadThroughput: Math.floor((400 * 1024) / 8),
      uploadThroughput: Math.floor((400 * 1024) / 8),
    });
  });

  it('maps offline to a disconnected link', async () => {
    await emulateTool.execute({ tabId: 1, networkProfile: 'offline' });
    expect(callFor('Network.emulateNetworkConditions')).toEqual({
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
  });

  it('lets explicit network fields override the profile', async () => {
    await emulateTool.execute({
      tabId: 1,
      networkProfile: 'fast3g',
      network: { latencyMs: 123, downloadKbps: 1000 },
    });
    expect(callFor('Network.emulateNetworkConditions')).toEqual({
      offline: false,
      latency: 123,
      downloadThroughput: 128000,
      uploadThroughput: Math.floor((750 * 1024) / 8),
    });
  });

  it('keeps null network as an explicit reset', async () => {
    await emulateTool.execute({ tabId: 1, network: null });
    expect(callFor('Network.emulateNetworkConditions')).toEqual({
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  });

  it('rejects an unknown profile', async () => {
    const res = await emulateTool.execute({ tabId: 1, networkProfile: 'bogus' as any });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/networkProfile must be one of/);
    expect(mocks.attach).not.toHaveBeenCalled();
  });
});

describe('chrome_emulate cpu profiles', () => {
  it('maps a named CPU profile to a throttling rate', async () => {
    await emulateTool.execute({ tabId: 1, cpuProfile: '6x' });
    expect(callFor('Emulation.setCPUThrottlingRate')).toEqual({ rate: 6 });
  });

  it('maps none to rate 1', async () => {
    await emulateTool.execute({ tabId: 1, cpuProfile: 'none' });
    expect(callFor('Emulation.setCPUThrottlingRate')).toEqual({ rate: 1 });
  });

  it('lets an explicit cpuThrottlingRate override the profile and clamps it', async () => {
    await emulateTool.execute({ tabId: 1, cpuProfile: '10x', cpuThrottlingRate: 2 });
    expect(callFor('Emulation.setCPUThrottlingRate')).toEqual({ rate: 2 });

    mocks.sendCommand.mockClear();
    await emulateTool.execute({ tabId: 1, cpuProfile: '10x', cpuThrottlingRate: 99 });
    expect(callFor('Emulation.setCPUThrottlingRate')).toEqual({ rate: 20 });
  });

  it('rejects an unknown CPU profile', async () => {
    const res = await emulateTool.execute({ tabId: 1, cpuProfile: '2x' as any });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/cpuProfile must be one of/);
  });
});

describe('chrome_emulate reset', () => {
  it('clears CPU and network overrides', async () => {
    const res = await emulateTool.execute({ tabId: 1, reset: true });
    const payload = body(res);

    expect(payload.applied).toContain('reset');
    expect(callFor('Emulation.setCPUThrottlingRate')).toEqual({ rate: 1 });
    expect(callFor('Network.emulateNetworkConditions')).toEqual({
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    expect(mocks.detach).toHaveBeenCalledWith(1, 'emulate');
  });

  it('reset takes precedence over profile application', async () => {
    await emulateTool.execute({
      tabId: 1,
      reset: true,
      networkProfile: 'slow3g',
      cpuProfile: '4x',
    });
    expect(callFor('Network.emulateNetworkConditions')).toEqual({
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    expect(callFor('Emulation.setCPUThrottlingRate')).toEqual({ rate: 1 });
  });
});

describe('profile tables and resolver', () => {
  it('exports the documented presets', () => {
    expect(Object.keys(NETWORK_PROFILES)).toEqual(['slow3g', 'fast3g', '4g', 'offline', 'cable']);
    expect(CPU_PROFILES).toEqual({ none: 1, '4x': 4, '6x': 6, '10x': 10 });
  });

  it('resolves without a profile and with partial overrides', () => {
    expect(resolveNetworkConditions(undefined, undefined)).toEqual({
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    expect(resolveNetworkConditions(undefined, { offline: true, latencyMs: 50 })).toEqual({
      offline: true,
      latency: 50,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
  });
});
