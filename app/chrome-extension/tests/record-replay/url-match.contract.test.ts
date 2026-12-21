import { describe, expect, it } from 'vitest';
import {
  hostnameMatchesDomain,
  matchesAnyUrlRule,
  matchesUrlRule,
} from '@/entrypoints/background/record-replay/url-match';

describe('V2 URL/domain matching', () => {
  it('matches exact hosts and real subdomains only', () => {
    expect(hostnameMatchesDomain('example.com', 'example.com')).toBe(true);
    expect(hostnameMatchesDomain('a.example.com', 'example.com')).toBe(true);
    expect(hostnameMatchesDomain('evil-example.com', 'example.com')).toBe(false);
    expect(hostnameMatchesDomain('example.com.evil.test', 'example.com')).toBe(false);
    expect(hostnameMatchesDomain('example.com', '.example.com')).toBe(true);
  });

  it('rejects substring domain matches in full URL rules', () => {
    expect(
      matchesUrlRule('https://evil-example.com/path', {
        kind: 'domain',
        value: 'example.com',
      }),
    ).toBe(false);
    expect(
      matchesUrlRule('https://sub.example.com/path', {
        kind: 'domain',
        value: 'example.com',
      }),
    ).toBe(true);
  });

  it('compares URL rules by origin + pathname, not raw prefix', () => {
    expect(
      matchesUrlRule('https://example.com.evil.test/login', {
        kind: 'url',
        value: 'https://example.com',
      }),
    ).toBe(false);
    expect(
      matchesUrlRule('http://example.com/login', {
        kind: 'url',
        value: 'https://example.com',
      }),
    ).toBe(false);
    expect(
      matchesUrlRule('https://example.com/login?x=1', {
        kind: 'url',
        value: 'https://example.com',
      }),
    ).toBe(true);
    expect(
      matchesUrlRule('https://example.com/admin', {
        kind: 'url',
        value: 'https://example.com/login',
      }),
    ).toBe(false);
  });

  it('matches path prefixes on the parsed pathname', () => {
    expect(matchesUrlRule('https://example.com/app/x', { kind: 'path', value: '/app' })).toBe(true);
    expect(matchesUrlRule('https://evil.test/app', { kind: 'path', value: '/app' })).toBe(true);
    expect(matchesUrlRule('https://example.com/other', { kind: 'path', value: 'app' })).toBe(false);
  });

  it('any-rule matching short-circuits safely', () => {
    expect(
      matchesAnyUrlRule('https://example.com/a', [
        { kind: 'domain', value: 'evil-example.com' },
        { kind: 'domain', value: 'example.com' },
      ]),
    ).toBe(true);
  });
});
