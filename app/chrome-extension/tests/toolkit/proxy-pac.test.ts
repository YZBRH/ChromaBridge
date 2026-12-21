// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  defaultWebToolkitSettings,
  makeProxyProfile,
  makeProxyRule,
  type ProxySettings,
} from 'chromabridge-shared';
import { buildProxyPac } from '@/entrypoints/background/toolkit/proxy';

function evaluatePac(pac: string, url: string, host: string): string {
  const run = new Function('url', 'host', `${pac}\nreturn FindProxyForURL(url, host);`);
  return String(run(url, host));
}

function routingSettings(): ProxySettings {
  const base = defaultWebToolkitSettings().proxy;
  const socks = makeProxyProfile({
    id: 'pp_socks',
    name: 'socks',
    type: 'socks5',
    host: '127.0.0.1',
    port: 1080,
  });
  const http = makeProxyProfile({
    id: 'pp_http',
    name: 'http',
    type: 'http',
    host: 'proxy.test',
    port: 8080,
  });
  base.profiles = [socks, http];
  base.activeProfileId = socks.id;
  base.rules = [
    makeProxyRule({
      name: '内网直连',
      targets: ['internal.example.com'],
      action: 'direct',
    }),
    makeProxyRule({
      name: '公司域名',
      targets: ['*.example.com', '10.0.0.0/8'],
      action: 'proxy',
      profileId: socks.id,
    }),
    makeProxyRule({
      name: 'API',
      targets: ['api.test'],
      action: 'proxy',
      profileId: http.id,
    }),
  ];
  return base;
}

describe('proxy PAC generator', () => {
  it('routes by ordered rules, first match wins', () => {
    const pac = buildProxyPac(routingSettings());
    expect(evaluatePac(pac, 'https://internal.example.com/', 'internal.example.com')).toBe(
      'DIRECT',
    );
    expect(evaluatePac(pac, 'https://a.example.com/', 'a.example.com')).toBe(
      'SOCKS5 127.0.0.1:1080',
    );
    expect(evaluatePac(pac, 'https://api.test/', 'api.test')).toBe('PROXY proxy.test:8080');
    expect(evaluatePac(pac, 'https://other.test/', 'other.test')).toBe('DIRECT');
  });

  it('matches CIDR blocks and wildcard hosts', () => {
    const pac = buildProxyPac(routingSettings());
    expect(evaluatePac(pac, 'http://10.1.2.3/', '10.1.2.3')).toBe('SOCKS5 127.0.0.1:1080');
    expect(evaluatePac(pac, 'http://192.168.1.1/', '192.168.1.1')).toBe('DIRECT');
    expect(evaluatePac(pac, 'https://deep.a.example.com/', 'deep.a.example.com')).toBe(
      'SOCKS5 127.0.0.1:1080',
    );
  });

  it('matches the apex for *.domain targets like hostMatchesTarget', () => {
    const pac = buildProxyPac(routingSettings());
    expect(evaluatePac(pac, 'https://example.com/', 'example.com')).toBe('SOCKS5 127.0.0.1:1080');
    expect(evaluatePac(pac, 'https://deep.example.com/', 'deep.example.com')).toBe(
      'SOCKS5 127.0.0.1:1080',
    );
  });

  it('keeps loopback direct even with a catch-all rule', () => {
    const settings = routingSettings();
    settings.rules = [makeProxyRule({ name: 'all', targets: ['*'], action: 'proxy' })];
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'http://localhost:12307/', 'localhost')).toBe('DIRECT');
    expect(evaluatePac(pac, 'http://127.0.0.1:12307/', '127.0.0.1')).toBe('DIRECT');
    expect(evaluatePac(pac, 'https://any.test/', 'any.test')).toBe('SOCKS5 127.0.0.1:1080');
  });

  it('falls back to the default server for action=proxy rules without a server', () => {
    const settings = routingSettings();
    settings.activeProfileId = 'pp_http';
    settings.rules = [makeProxyRule({ name: 'all', targets: ['*'], action: 'proxy' })];
    const pac = buildProxyPac(settings);
    expect(evaluatePac(pac, 'https://any.test/', 'any.test')).toBe('PROXY proxy.test:8080');
  });

  it('produces valid JavaScript for server maps and empty rules', () => {
    const settings = routingSettings();
    settings.rules = [];
    const pac = buildProxyPac(settings);
    expect(pac).not.toContain('undefined');
    expect(evaluatePac(pac, 'https://other.test/', 'other.test')).toBe('DIRECT');
  });
});
