// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  defaultWebToolkitSettings,
  makeProxyChain,
  makeProxyChainHop,
  makeProxyPool,
  makeProxyPoolMember,
  makeProxyProfile,
  makeProxyRule,
  normalizeWebToolkitSettings,
  type ProxySettings,
} from 'chromabridge-shared';
import {
  buildProxyPac,
  proxyEgressIssues,
  setChainPorts,
} from '@/entrypoints/background/toolkit/proxy';

function evaluatePac(pac: string, url: string, host: string): string {
  const run = new Function('url', 'host', `${pac}\nreturn FindProxyForURL(url, host);`);
  return String(run(url, host));
}

function baseSettings(): ProxySettings {
  const settings = defaultWebToolkitSettings().proxy;
  settings.profiles = [
    makeProxyProfile({
      id: 'pp_server',
      name: 'server',
      type: 'http',
      host: 'proxy.test',
      port: 8080,
    }),
  ];
  settings.activeProfileId = 'pp_server';
  settings.pools = [
    makeProxyPool({
      id: 'pool_a',
      name: 'pool',
      members: [makeProxyPoolMember({ id: 'pm_a', url: 'socks5://127.0.0.1:1080' })],
      activeMemberId: 'pm_a',
    }),
  ];
  settings.chains = [
    makeProxyChain({
      id: 'chain_a',
      name: 'chain',
      hops: [
        makeProxyChainHop({ type: 'http', host: 'a.test', port: 1 }),
        makeProxyChainHop({ type: 'socks5', host: 'b.test', port: 2 }),
      ],
    }),
  ];
  return settings;
}

describe('proxy egress targets', () => {
  it('routes a rule through a pool member and a chain relay port', () => {
    const settings = baseSettings();
    settings.rules = [
      makeProxyRule({
        name: 'pool',
        targets: ['pool.test'],
        action: 'proxy',
        targetKind: 'pool',
        targetId: 'pool_a',
      }),
      makeProxyRule({
        name: 'chain',
        targets: ['chain.test'],
        action: 'proxy',
        targetKind: 'chain',
        targetId: 'chain_a',
      }),
    ];
    setChainPorts(new Map([['chain_a', 43210]]));
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://pool.test/', 'pool.test')).toBe('SOCKS5 127.0.0.1:1080');
    expect(evaluatePac(pac, 'https://chain.test/', 'chain.test')).toBe('PROXY 127.0.0.1:43210');
    setChainPorts(new Map());
  });

  it('fails closed when a rule target is missing or the chain is not running', () => {
    const settings = baseSettings();
    settings.rules = [
      makeProxyRule({
        name: 'dead chain',
        targets: ['dead.test'],
        action: 'proxy',
        targetKind: 'chain',
        targetId: 'chain_a',
      }),
      makeProxyRule({
        name: 'empty pool',
        targets: ['empty.test'],
        action: 'proxy',
        targetKind: 'pool',
        targetId: 'pool_a',
      }),
    ];
    settings.pools[0].members = [];
    settings.pools[0].activeMemberId = '';
    setChainPorts(new Map());
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://dead.test/', 'dead.test')).toBe('PROXY 127.0.0.1:1');
    expect(evaluatePac(pac, 'https://empty.test/', 'empty.test')).toBe('PROXY 127.0.0.1:1');
    expect(proxyEgressIssues(settings)).toEqual(['dead chain', 'empty pool']);
  });

  it('does not warn about broken proxy rules shadowed by an earlier direct catch-all', () => {
    const settings = baseSettings();
    settings.rules = [
      makeProxyRule({ name: 'all direct', targets: ['*'], action: 'direct' }),
      makeProxyRule({
        name: 'dead but shadowed',
        targets: ['*.corp'],
        action: 'proxy',
        targetKind: 'chain',
        targetId: 'chain_a',
      }),
    ];
    setChainPorts(new Map());
    expect(proxyEgressIssues(settings)).toEqual([]);
  });

  it('fails closed when a server target has no usable host/port', () => {
    const settings = baseSettings();
    // Simulate a malformed profile that survived normalization.
    settings.profiles[0].host = '';
    settings.rules = [
      makeProxyRule({
        name: 'bad server',
        targets: ['bad.test'],
        action: 'proxy',
        targetKind: 'server',
        targetId: 'pp_server',
      }),
    ];
    setChainPorts(new Map());
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://bad.test/', 'bad.test')).toBe('PROXY 127.0.0.1:1');
    expect(proxyEgressIssues(settings)).toEqual(['bad server']);
  });

  it('fails closed when a default rule points at a selected pool with no usable member', () => {
    const settings = baseSettings();
    settings.activePoolId = 'pool_a';
    settings.pools[0].members = [];
    settings.pools[0].activeMemberId = '';
    settings.rules = [makeProxyRule({ name: 'default', targets: ['any.test'], action: 'proxy' })];
    setChainPorts(new Map());
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://any.test/', 'any.test')).toBe('PROXY 127.0.0.1:1');
    expect(proxyEgressIssues(settings)).toEqual(['default']);
  });

  it('matches host:port rule targets only on that port', () => {
    const settings = baseSettings();
    settings.rules = [
      makeProxyRule({
        name: 'port',
        targets: ['proxy.test:8080'],
        action: 'proxy',
        targetKind: 'server',
        targetId: 'pp_server',
      }),
    ];
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://proxy.test:8080/x', 'proxy.test')).toBe(
      'PROXY proxy.test:8080',
    );
    expect(evaluatePac(pac, 'https://proxy.test:9090/x', 'proxy.test')).toBe('DIRECT');
  });

  it('falls back to the active pool for rules without an explicit target', () => {
    const settings = baseSettings();
    settings.activePoolId = 'pool_a';
    settings.rules = [
      makeProxyRule({ name: 'default egress', targets: ['any.test'], action: 'proxy' }),
    ];
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://any.test/', 'any.test')).toBe('SOCKS5 127.0.0.1:1080');
  });

  it('migrates legacy profileId rules to server targets', () => {
    const settings = normalizeWebToolkitSettings({
      proxy: {
        enabled: true,
        profiles: [{ id: 'p1', name: 'one', type: 'http', host: 'h', port: 1 }],
        rules: [
          { id: 'r1', name: 'legacy', targets: ['x.test'], action: 'proxy', profileId: 'p1' },
        ],
      },
    });
    expect(settings.proxy.rules[0].targetKind).toBe('server');
    expect(settings.proxy.rules[0].targetId).toBe('p1');
    expect(settings.proxy.rules[0].profileId).toBe('p1');
    expect(settings.proxy.testTimeoutMs).toBe(4000);
    expect(settings.proxy.chains).toEqual([]);
  });

  it('migrates inline chain hops into proxy-server references', () => {
    const settings = normalizeWebToolkitSettings({
      proxy: {
        profiles: [],
        chains: [
          {
            id: 'c1',
            name: 'legacy',
            hops: [
              {
                id: 'h1',
                type: 'socks5',
                host: 'hop.test',
                port: 1080,
                username: 'u',
                password: 'p',
              },
            ],
          },
        ],
      },
    });
    const chain = settings.proxy.chains[0];
    expect(chain.hops[0].source).toBe('server');
    const profile = settings.proxy.profiles.find((item) => item.id === chain.hops[0].targetId);
    expect(profile).toMatchObject({
      type: 'socks5',
      host: 'hop.test',
      port: 1080,
      username: 'u',
      password: 'p',
    });
  });

  it('keeps dangling chain/pool references so the proxy can fail closed', () => {
    const settings = normalizeWebToolkitSettings({
      proxy: {
        chains: [
          {
            id: 'c1',
            name: 'chain',
            hops: [
              { type: 'http', host: 'a', port: 1 },
              { type: 'http', host: 'b', port: 2 },
            ],
          },
        ],
        pools: [{ id: 'p1', name: 'pool', members: [] }],
        rules: [
          {
            id: 'r1',
            name: 'ok',
            targets: ['a.test'],
            action: 'proxy',
            targetKind: 'chain',
            targetId: 'c1',
          },
          {
            id: 'r2',
            name: 'gone',
            targets: ['b.test'],
            action: 'proxy',
            targetKind: 'pool',
            targetId: 'nope',
          },
        ],
      },
    });
    expect(settings.proxy.chains).toHaveLength(1);
    expect(settings.proxy.chains[0].hops).toHaveLength(2);
    const [ok, gone] = settings.proxy.rules;
    expect(ok.targetKind).toBe('chain');
    expect(ok.targetId).toBe('c1');
    expect(gone.targetKind).toBe('pool');
    expect(gone.targetId).toBe('nope');
  });
});
