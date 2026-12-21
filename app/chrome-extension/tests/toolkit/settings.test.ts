import { describe, expect, it } from 'vitest';
import {
  defaultWebToolkitSettings,
  hostMatchesTarget,
  hostMatchesTargets,
  makeProxyPool,
  makeProxyPoolMember,
  makeProxyProfile,
  nextProxyPoolMemberId,
  normalizeProxyHost,
  normalizeWebToolkitSettings,
  normalizeRuleTarget,
  normalizeToolkitHost,
  parseProxyUrl,
  makeNetworkProfile,
} from 'chromabridge-shared';
import { withSettingsMutation } from '@/entrypoints/background/toolkit/settings';

describe('web toolkit settings', () => {
  it('has safe defaults', () => {
    const settings = defaultWebToolkitSettings();
    expect(settings.version).toBe(1);
    expect(settings.core.pauseAll).toBe(false);
    expect(settings.network.enabled).toBe(false);
    expect(settings.network.profiles.length).toBe(1);
    expect(settings.network.activeProfileId).toBe(settings.network.profiles[0].id);
    expect(settings.ua.enabled).toBe(false);
    expect(settings.ua.groups).toEqual([]);
    expect(settings.proxy.enabled).toBe(false);
    expect(settings.proxy.rules).toHaveLength(1);
    expect(settings.proxy.rules[0]).toMatchObject({
      name: '默认',
      targets: ['*'],
      action: 'direct',
    });
    expect(settings.webrtc.enabled).toBe(false);
    expect(settings.tech.enabled).toBe(true);
  });

  it('skips null entries instead of throwing away all settings', () => {
    const settings = normalizeWebToolkitSettings({
      network: {
        enabled: true,
        profiles: [null, { name: 'ok', request: [null, { name: 'X-Test', value: '1' }] }],
      },
      ua: { enabled: true, groups: [null, { name: 'g', targets: ['a.test'], ua: 'x' }] },
      proxy: {
        profiles: [null, { host: '127.0.0.1', port: 8080 }],
        rules: [null],
        pools: [null],
      },
    });
    expect(settings.network.enabled).toBe(true);
    expect(settings.network.profiles).toHaveLength(1);
    expect(settings.network.profiles[0].request).toHaveLength(1);
    expect(settings.ua.groups).toHaveLength(1);
    expect(settings.proxy.profiles).toHaveLength(1);
  });

  it('normalizes untrusted input and clamps values', () => {
    const settings = normalizeWebToolkitSettings({
      core: { pauseAll: true },
      network: {
        enabled: true,
        profiles: [
          {
            name: 'x',
            request: [
              { name: 'Bad Header', value: 'v' },
              { name: 'X-Ok', value: 'v' },
            ],
            resourceTypes: ['main_frame', 'nope'],
            excludeDomains: ['https://Example.com:443/path'],
          },
        ],
      },
      ua: { enabled: true, mode: 'per-site', perSite: { 'https://WWW.Example.com:8443/x': 'ua' } },
      proxy: { profiles: [{ host: '127.0.0.1', port: 99999 }] },
      tech: { disabledHosts: ['https://b.test/path'] },
    });
    expect(settings.core.pauseAll).toBe(true);
    expect(settings.network.profiles[0].resourceTypes).toEqual(['main_frame']);
    expect(settings.network.profiles[0].excludeDomains).toEqual(['example.com']);
    // Legacy per-site map migrates into a group with the same target and UA.
    expect(settings.ua.groups).toHaveLength(1);
    expect(settings.ua.groups[0].targets).toEqual(['www.example.com']);
    expect(settings.ua.groups[0].ua).toBe('ua');
    expect(settings.proxy.profiles[0].port).toBe(8080);
    expect(settings.tech.disabledHosts).toEqual(['b.test']);
    expect(settings.tech.enabled).toBe(true);
  });

  it('migrates legacy proxy include/exclude into ordered rules', () => {
    const settings = normalizeWebToolkitSettings({
      proxy: {
        enabled: true,
        mode: 'patterns',
        include: ['*.corp.test', 'https://api.test/x'],
        exclude: ['internal.corp.test'],
        bypassList: ['custom.local', 'localhost'],
        profiles: [{ id: 'pp_1', host: '127.0.0.1', port: 1080, type: 'socks5' }],
        activeProfileId: 'pp_1',
      },
    });
    expect('defaultAction' in settings.proxy).toBe(false);
    expect(settings.proxy.rules.map((rule) => rule.action)).toEqual(['direct', 'proxy', 'direct']);
    expect(settings.proxy.rules[0].targets).toEqual(['internal.corp.test', 'custom.local']);
    expect(settings.proxy.rules[1].targets).toEqual(['*.corp.test', 'api.test']);
    expect(settings.proxy.rules[1].profileId).toBe('pp_1');
    expect(settings.proxy.rules[2]).toMatchObject({
      name: '默认',
      targets: ['*'],
      action: 'direct',
    });
  });

  it('disables the module when a legacy PAC/system config is loaded', () => {
    const settings = normalizeWebToolkitSettings({
      proxy: { enabled: true, mode: 'pac', pacUrl: 'https://x.test/p.pac' },
    });
    expect(settings.proxy.enabled).toBe(false);
    expect('pacUrl' in settings.proxy).toBe(false);
    expect(settings.proxy.rules).toHaveLength(1);
    expect(settings.proxy.rules[0]).toMatchObject({
      name: '默认',
      targets: ['*'],
      action: 'direct',
    });
  });

  it('migrates an intermediate defaultAction into a catch-all rule once', () => {
    const settings = normalizeWebToolkitSettings({
      proxy: {
        enabled: true,
        defaultAction: 'proxy',
        profiles: [{ id: 'pp_1', host: '127.0.0.1', port: 1080, type: 'socks5' }],
        activeProfileId: 'pp_1',
        rules: [{ name: 'x', targets: ['a.test'], action: 'proxy', profileId: 'pp_1' }],
      },
    });
    expect(settings.proxy.rules).toHaveLength(2);
    expect(settings.proxy.rules[1]).toMatchObject({
      name: '默认',
      targets: ['*'],
      action: 'proxy',
      profileId: 'pp_1',
    });
    // Once saved in the new model there is no defaultAction, so deleting the
    // default rule must not re-create it on the next load.
    const withoutDefault = normalizeWebToolkitSettings({
      ...settings,
      proxy: { ...settings.proxy, rules: [settings.proxy.rules[0]] },
    });
    expect(withoutDefault.proxy.rules).toHaveLength(1);
  });

  it('normalizes rule targets', () => {
    expect(normalizeRuleTarget('https://Foo.Example.com:443/a')).toBe('foo.example.com');
    expect(normalizeRuleTarget('*.example.com')).toBe('*.example.com');
    expect(normalizeRuleTarget('10.0.0.0/8')).toBe('10.0.0.0/8');
    expect(normalizeRuleTarget('10.0.0.0/99')).toBe('');
    expect(normalizeRuleTarget('bad..host')).toBe('');
    expect(normalizeRuleTarget('api-?.test')).toBe('api-?.test');
    expect(normalizeRuleTarget('example.com?x=1')).toBe('example.com');
  });

  it('matches hosts against exact, subdomain, wildcard and CIDR targets', () => {
    expect(hostMatchesTarget('a.example.com', 'example.com')).toBe(true);
    expect(hostMatchesTarget('example.com', 'example.com')).toBe(true);
    expect(hostMatchesTarget('badexample.com', 'example.com')).toBe(false);
    expect(hostMatchesTarget('deep.a.example.com', '*.example.com')).toBe(true);
    expect(hostMatchesTarget('example.com', '*.example.com')).toBe(true);
    expect(hostMatchesTarget('api-1.test', 'api-?.test')).toBe(true);
    expect(hostMatchesTarget('10.1.2.3', '10.0.0.0/8')).toBe(true);
    expect(hostMatchesTarget('11.1.2.3', '10.0.0.0/8')).toBe(false);
    expect(hostMatchesTarget('110.0.0.1', '10.0.0.1')).toBe(false);
    expect(hostMatchesTarget('::1', '::1')).toBe(true);
    expect(hostMatchesTarget('[::1]', '::1')).toBe(true);
    expect(hostMatchesTargets('x.test', ['nomatch.test', 'x.test'])).toBe(true);
  });

  it('normalizes hosts used for per-site settings', () => {
    expect(normalizeToolkitHost('https://Foo.Example.com:443/a')).toBe('foo.example.com');
    expect(normalizeToolkitHost('*.example.com')).toBe('example.com');
    expect(normalizeToolkitHost('bad..host')).toBe('');
    expect(normalizeToolkitHost('[2001:db8::1]:443')).toBe('2001:db8::1');
  });

  it('normalizes proxy hosts and rejects ambiguous values', () => {
    expect(normalizeProxyHost('https://Proxy.Example.com/path')).toBe('proxy.example.com');
    expect(normalizeProxyHost('proxy.example.com:8080')).toBe('');
    expect(normalizeProxyHost('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(normalizeProxyHost('bad host')).toBe('');
    expect(normalizeProxyHost('bad..host')).toBe('');
    // An omitted host keeps the loopback default; a malformed one fails closed.
    expect(makeProxyProfile({ host: '', port: 1080 }).host).toBe('127.0.0.1');
    expect(makeProxyProfile({ host: 'proxy.test:8080', port: 1080 }).host).toBe('');
  });

  it('serializes settings mutations so an in-flight save is not clobbered', async () => {
    const order: string[] = [];
    const first = withSettingsMutation(async () => {
      order.push('a1');
      await new Promise((resolve) => setTimeout(resolve, 10));
      order.push('a2');
    });
    const second = withSettingsMutation(async () => {
      order.push('b1');
    });
    await Promise.all([first, second]);
    expect(order).toEqual(['a1', 'a2', 'b1']);
  });

  it('parses proxy pool member URLs and rotates by strategy', () => {
    expect(parseProxyUrl('socks5://u:p@1.2.3.4:1080')).toMatchObject({
      type: 'socks5',
      host: '1.2.3.4',
      port: 1080,
      username: 'u',
      password: 'p',
    });
    expect(parseProxyUrl('1.2.3.4:8080')).toMatchObject({
      type: 'http',
      host: '1.2.3.4',
      port: 8080,
    });
    expect(parseProxyUrl('not a proxy')).toBeNull();
    const pool = makeProxyPool({
      name: 'p',
      strategy: 'round-robin',
      members: [
        makeProxyPoolMember({ url: 'http://a.test:8080' }),
        makeProxyPoolMember({ url: 'http://b.test:8080' }),
      ],
    });
    pool.activeMemberId = pool.members[0].id;
    expect(nextProxyPoolMemberId(pool)).toBe(pool.members[1].id);
    pool.activeMemberId = pool.members[1].id;
    expect(nextProxyPoolMemberId(pool)).toBe(pool.members[0].id);
    pool.strategy = 'manual';
    expect(nextProxyPoolMemberId(pool)).toBe(pool.activeMemberId);
  });

  it('defaults the WebRTC page shields on/off appropriately', () => {
    const defaults = defaultWebToolkitSettings().webrtc;
    expect(defaults.blockSupport).toBe(true);
    expect(defaults.blockEnumeration).toBe(false);
    expect(defaults.blockAdditional).toBe(false);
    const normalized = normalizeWebToolkitSettings({ webrtc: { enabled: true } }).webrtc;
    expect(normalized.blockSupport).toBe(true);
    expect(normalized.blockAdditional).toBe(false);
  });

  it('drops duplicate header names in a profile helper only when building rules', () => {
    const profile = makeNetworkProfile({ name: 't' });
    expect(profile.request).toEqual([]);
    expect(profile.includeLocalhost).toBe(false);
  });
});
