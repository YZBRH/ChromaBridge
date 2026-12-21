import { describe, expect, it, vi } from 'vitest';
import { defaultWebToolkitSettings, makeProxyPool, makeProxyPoolMember } from 'chromabridge-shared';
import {
  PROXY_POOL_ALARM,
  proxyPoolRotationPlan,
  syncProxyPoolAlarm,
  type ProxyAlarmApi,
} from '@/entrypoints/background/toolkit/proxy-pool';

function poolSettings(options: { strategy?: 'manual' | 'round-robin' | 'random' } = {}) {
  const settings = defaultWebToolkitSettings();
  const pool = makeProxyPool({
    name: 'p',
    strategy: options.strategy ?? 'round-robin',
    rotateSeconds: 120,
    members: [
      makeProxyPoolMember({ url: 'http://a.test:8080' }),
      makeProxyPoolMember({ url: 'http://b.test:8080' }),
    ],
  });
  settings.proxy.enabled = true;
  settings.proxy.pools = [pool];
  settings.proxy.activePoolId = pool.id;
  return { settings, pool };
}

function fakeAlarmApi(): ProxyAlarmApi & {
  alarms: Map<string, { periodInMinutes?: number }>;
} {
  const alarms = new Map<string, { periodInMinutes?: number }>();
  return {
    alarms,
    get: vi.fn(async (name: string) => alarms.get(name)),
    create: vi.fn((name: string, info: { periodInMinutes: number }) => {
      alarms.set(name, { ...info });
    }),
    clear: vi.fn((name: string) => alarms.delete(name)),
  } as ProxyAlarmApi & { alarms: Map<string, { periodInMinutes?: number }> };
}

describe('proxy pool rotation alarm lifecycle', () => {
  it('requests no alarm when the proxy module is disabled or paused', () => {
    const { settings } = poolSettings();
    settings.proxy.enabled = false;
    expect(proxyPoolRotationPlan(settings)).toEqual({ alarm: false, periodInMinutes: 0 });
    settings.proxy.enabled = true;
    settings.core.pauseAll = true;
    expect(proxyPoolRotationPlan(settings)).toEqual({ alarm: false, periodInMinutes: 0 });
  });

  it('requests no alarm for manual pools, single-member pools or unused pools', () => {
    const manual = poolSettings({ strategy: 'manual' });
    expect(proxyPoolRotationPlan(manual.settings)).toEqual({
      alarm: false,
      periodInMinutes: 0,
    });

    const single = poolSettings();
    single.pool.members = single.pool.members.slice(0, 1);
    expect(proxyPoolRotationPlan(single.settings)).toEqual({
      alarm: false,
      periodInMinutes: 0,
    });

    const unused = poolSettings();
    unused.settings.proxy.activePoolId = null;
    unused.settings.proxy.rules = [];
    expect(proxyPoolRotationPlan(unused.settings)).toEqual({
      alarm: false,
      periodInMinutes: 0,
    });
  });

  it('uses the fastest rotation interval of in-use pools', () => {
    const { settings } = poolSettings();
    const slower = makeProxyPool({
      name: 'slow',
      strategy: 'random',
      rotateSeconds: 600,
      members: [
        makeProxyPoolMember({ url: 'http://c.test:8080' }),
        makeProxyPoolMember({ url: 'http://d.test:8080' }),
      ],
    });
    settings.proxy.pools.push(slower);
    settings.proxy.rules = [
      {
        id: 'r1',
        name: 'rule',
        enabled: true,
        targets: ['x.test'],
        action: 'proxy',
        targetKind: 'pool',
        targetId: slower.id,
        profileId: null,
      },
    ];
    // 120 s -> 2 min; the 600 s pool must not stretch the tick.
    expect(proxyPoolRotationPlan(settings)).toEqual({ alarm: true, periodInMinutes: 2 });
  });

  it('creates the alarm, leaves an equivalent alarm alone, and replaces a changed interval', async () => {
    const { settings, pool } = poolSettings();
    const api = fakeAlarmApi();
    expect(api.alarms.size).toBe(0);

    const created = await syncProxyPoolAlarm(settings, api);
    expect(created).toMatchObject({ alarm: true, periodInMinutes: 2, changed: true });
    expect(api.alarms.get(PROXY_POOL_ALARM)).toEqual({ periodInMinutes: 2 });

    const unchanged = await syncProxyPoolAlarm(settings, api);
    expect(unchanged.changed).toBe(false);
    expect(api.create).toHaveBeenCalledTimes(1);

    pool.rotateSeconds = 300;
    const replaced = await syncProxyPoolAlarm(settings, api);
    expect(replaced).toMatchObject({ alarm: true, periodInMinutes: 5, changed: true });
    expect(api.clear).toHaveBeenCalledWith(PROXY_POOL_ALARM);
    expect(api.alarms.get(PROXY_POOL_ALARM)).toEqual({ periodInMinutes: 5 });
  });

  it('clears the alarm when the proxy is disabled or every pool becomes manual', async () => {
    const { settings, pool } = poolSettings();
    const api = fakeAlarmApi();
    await syncProxyPoolAlarm(settings, api);
    expect(api.alarms.has(PROXY_POOL_ALARM)).toBe(true);

    settings.proxy.enabled = false;
    const disabled = await syncProxyPoolAlarm(settings, api);
    expect(disabled).toMatchObject({ alarm: false, changed: true });
    expect(api.alarms.has(PROXY_POOL_ALARM)).toBe(false);

    settings.proxy.enabled = true;
    await syncProxyPoolAlarm(settings, api);
    pool.strategy = 'manual';
    const manual = await syncProxyPoolAlarm(settings, api);
    expect(manual).toMatchObject({ alarm: false, changed: true });
    expect(api.alarms.has(PROXY_POOL_ALARM)).toBe(false);
  });
});
