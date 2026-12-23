import { describe, expect, test } from '@jest/globals';
import { parseArgs } from './cli-options';

describe('standalone stealth CLI/env parsing', () => {
  test('validates CLI timezone, locale and userAgent values', () => {
    const parsed = parseArgs(
      [
        '--stealth',
        '--stealth-timezone',
        'America/New_York',
        '--stealth-locale',
        'zh-CN',
        '--stealth-user-agent',
        'Custom UA',
      ],
      {},
    );
    expect(parsed.stealth).toBe(true);
    expect(parsed.stealthTimezone).toBe('America/New_York');
    expect(parsed.stealthLocale).toBe('zh-CN');
    expect(parsed.stealthUserAgent).toBe('Custom UA');
  });

  test('rejects flag-looking values instead of swallowing --no-stealth', () => {
    expect(() => parseArgs(['--stealth-locale', '--no-stealth'], {})).toThrow(/BCP 47/);
    expect(() => parseArgs(['--stealth-timezone', '--no-stealth'], {})).toThrow(/IANA/);
    expect(() => parseArgs(['--stealth-user-agent', '--no-stealth'], {})).toThrow(
      /requires a value/,
    );
  });

  test('rejects invalid timezone and locale values', () => {
    expect(() => parseArgs(['--stealth-timezone', 'Mars/Phobos'], {})).toThrow(/IANA/);
    expect(() => parseArgs(['--stealth-timezone', 'Europe/Berlin'], {})).not.toThrow();
    expect(() => parseArgs(['--stealth-locale', 'en_US'], {})).toThrow(/BCP 47/);
    expect(() => parseArgs(['--stealth-locale', 'en-US'], {})).not.toThrow();
    expect(() => parseArgs(['--stealth-user-agent', 'UA\nInjected: 1'], {})).toThrow(
      /printable ASCII/,
    );
  });

  test('validates stealth values supplied through the environment', () => {
    const valid = parseArgs([], {
      CHROME_MCP_STEALTH: '1',
      CHROME_MCP_STEALTH_TIMEZONE: ' Europe/Berlin ',
      CHROME_MCP_STEALTH_LOCALE: 'de-DE',
      CHROME_MCP_STEALTH_USER_AGENT: 'Mozilla/5.0 Chrome/150',
    });
    expect(valid.stealth).toBe(true);
    expect(valid.stealthTimezone).toBe('Europe/Berlin');
    expect(valid.stealthLocale).toBe('de-DE');
    expect(valid.stealthUserAgent).toBe('Mozilla/5.0 Chrome/150');

    expect(() => parseArgs([], { CHROME_MCP_STEALTH_TIMEZONE: 'Mars/Phobos' })).toThrow(
      /CHROME_MCP_STEALTH_TIMEZONE/,
    );
    expect(() => parseArgs([], { CHROME_MCP_STEALTH_LOCALE: 'en_US' })).toThrow(
      /CHROME_MCP_STEALTH_LOCALE/,
    );
    expect(() => parseArgs([], { CHROME_MCP_STEALTH_USER_AGENT: 'UA\nInjected' })).toThrow(
      /CHROME_MCP_STEALTH_USER_AGENT/,
    );
  });

  test('CHROME_MCP_STEALTH=0 does not block hub reuse', () => {
    expect(parseArgs([], { CHROME_MCP_STEALTH: '0' }).policyFlags).not.toContain('--stealth (env)');
    expect(parseArgs([], { CHROME_MCP_STEALTH: 'false' }).policyFlags).not.toContain(
      '--stealth (env)',
    );
    expect(parseArgs([], { CHROME_MCP_STEALTH: '1' }).policyFlags).toContain('--stealth (env)');
    expect(parseArgs([], { CHROME_MCP_STEALTH: 'true' }).policyFlags).toContain('--stealth (env)');
  });

  test('CLI stealth flags still participate in hub reuse policy checks', () => {
    expect(parseArgs(['--stealth'], {}).policyFlags).toContain('--stealth');
    expect(parseArgs(['--no-stealth'], {}).policyFlags).toContain('--no-stealth');
    expect(parseArgs(['--stealth-timezone', 'America/New_York'], {}).policyFlags).toContain(
      '--stealth-timezone',
    );
  });
});
