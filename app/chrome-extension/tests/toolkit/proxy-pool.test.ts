import { describe, expect, it } from 'vitest';
import { defaultWebToolkitSettings, makeProxyPool, makeProxyPoolMember } from 'chromabridge-shared';
import {
  fofaQuery,
  isRealProxyFailure,
  rotateActivePoolIfDue,
} from '@/entrypoints/background/toolkit/proxy-pool';

function settingsWithPool() {
  const settings = defaultWebToolkitSettings();
  const pool = makeProxyPool({
    name: 'p',
    strategy: 'round-robin',
    rotateSeconds: 30,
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

describe('proxy pool rotation', () => {
  it('rotates when due and respects the interval', () => {
    const { settings, pool } = settingsWithPool();
    pool.activeMemberId = pool.members[0].id;
    pool.lastRotateAt = 1_000;
    expect(rotateActivePoolIfDue(settings, 20_000)).toBe(false);
    expect(rotateActivePoolIfDue(settings, 31_500)).toBe(true);
    expect(pool.activeMemberId).toBe(pool.members[1].id);
    expect(pool.lastRotateAt).toBe(31_500);
  });

  it('rotates a pool referenced by a proxy rule even when it is not the active pool', () => {
    const { settings } = settingsWithPool();
    const other = makeProxyPool({
      name: 'other',
      strategy: 'round-robin',
      rotateSeconds: 30,
      members: [
        makeProxyPoolMember({ url: 'http://c.test:8080' }),
        makeProxyPoolMember({ url: 'http://d.test:8080' }),
      ],
    });
    other.activeMemberId = other.members[0].id;
    other.lastRotateAt = 0;
    settings.proxy.pools = [other];
    settings.proxy.activePoolId = '';
    settings.proxy.rules = [
      {
        id: 'r1',
        name: 'rule',
        enabled: true,
        targets: ['x.test'],
        action: 'proxy',
        targetKind: 'pool',
        targetId: other.id,
      } as any,
    ];
    expect(rotateActivePoolIfDue(settings, 99_999)).toBe(true);
    expect(other.activeMemberId).toBe(other.members[1].id);
  });

  it('never rotates manual pools or disabled proxies', () => {
    const { settings, pool } = settingsWithPool();
    pool.strategy = 'manual';
    expect(rotateActivePoolIfDue(settings, 99_999)).toBe(false);
    pool.strategy = 'round-robin';
    settings.proxy.enabled = false;
    expect(rotateActivePoolIfDue(settings, 99_999)).toBe(false);
  });
});

describe('FOFA country query rewrite', () => {
  it('replaces existing country terms instead of stacking them', () => {
    expect(fofaQuery({ query: 'protocol="http" && country="US"', country: 'de' })).toBe(
      'protocol="http" && country="DE"',
    );
    expect(fofaQuery({ query: '(protocol="http" && country="US")', country: 'CN' })).toBe(
      '(protocol="http") && country="CN"',
    );
  });

  it('removes country terms in &&, || and parenthesized positions', () => {
    expect(fofaQuery({ query: 'country="US" || protocol="http"', country: '' })).toBe(
      'protocol="http"',
    );
    expect(fofaQuery({ query: 'protocol="http" || country="US" && port="80"', country: '' })).toBe(
      'protocol="http" || port="80"',
    );
    expect(fofaQuery({ query: 'a="1" && country="US" && b="2"', country: '' })).toBe(
      'a="1" && b="2"',
    );
    // Single-quoted values are stripped too.
    expect(fofaQuery({ query: "protocol='http' && country='US'", country: '' })).toBe(
      "protocol='http'",
    );
  });

  it('validates the country code and keeps queries well formed', () => {
    expect(fofaQuery({ query: 'protocol="http"', country: 'USA' })).toBe('protocol="http"');
    expect(fofaQuery({ query: 'country="US"', country: '' })).toBe('protocol="socks5"');
    expect(fofaQuery({ query: 'protocol="http" || protocol="https"', country: 'US' })).toBe(
      '(protocol="http" || protocol="https") && country="US"',
    );
  });
});

describe('proxy test result classification', () => {
  it('only treats real proxy/network failures as dead', () => {
    expect(isRealProxyFailure({ ok: false, latencyMs: 1, kind: 'proxy' })).toBe(true);
    expect(isRealProxyFailure({ ok: false, latencyMs: 1 })).toBe(true);
    expect(isRealProxyFailure({ ok: false, skipped: true, latencyMs: 0, kind: 'control' })).toBe(
      false,
    );
    expect(isRealProxyFailure({ ok: false, controlPlane: true, latencyMs: 0 })).toBe(false);
    expect(isRealProxyFailure({ ok: true, latencyMs: 10, ip: '1.2.3.4' })).toBe(false);
  });
});
