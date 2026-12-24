import { afterEach, describe, expect, test } from '@jest/globals';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  READ_ONLY_SAFE_TOOLS,
  checkToolAllowed,
  checkUrlAllowed,
  loadSecurityPolicy,
  originRuleCoversMatchPattern,
  originRuleIntersectsHostWildcard,
  originRuleIntersectsMatchPattern,
  summarizePolicy,
  type SecurityPolicy,
} from './security-policy';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-mcp-policy-'));
  tempDirs.push(dir);
  return dir;
}

function writeConfig(dir: string, content: unknown): string {
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(
    configPath,
    typeof content === 'string' ? content : JSON.stringify(content),
    'utf8',
  );
  return configPath;
}

function policyFrom(config: Parameters<typeof loadSecurityPolicy>[0]): SecurityPolicy {
  // Point at a guaranteed-missing file under a temp dir so tests never read the
  // developer's real ~/.config.
  const dir = makeTempDir();
  return loadSecurityPolicy(config, { configPath: path.join(dir, 'absent.json') });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('checkUrlAllowed origin matching', () => {
  test('matches subdomains with a wildcard host and rejects lookalikes', () => {
    const policy = policyFrom({ allowedOrigins: ['*.example.com'] });

    expect(checkUrlAllowed('https://api.example.com/v1/items', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://deep.nested.example.com/', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://example.com/', policy).allowed).toBe(false);
    expect(checkUrlAllowed('https://evil-example.com/', policy).allowed).toBe(false);
  });

  test('supports the "*://*.host/*" syntax', () => {
    const policy = policyFrom({ allowedOrigins: ['*://*.example.com/*'] });

    expect(checkUrlAllowed('https://api.example.com/x', policy).allowed).toBe(true);
    expect(checkUrlAllowed('http://api.example.com/', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://api.other.com/', policy).allowed).toBe(false);
  });

  test('matches a scheme-wildcard rule with an exact host', () => {
    const policy = policyFrom({ allowedOrigins: ['*://example.com/*'] });

    expect(checkUrlAllowed('https://example.com/any/path', policy).allowed).toBe(true);
    expect(checkUrlAllowed('http://example.com/', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://sub.example.com/', policy).allowed).toBe(false);
  });

  test('matches a path glob and ignores unrelated paths', () => {
    const policy = policyFrom({ allowedOrigins: ['https://example.com/docs/*'] });

    expect(checkUrlAllowed('https://example.com/docs/', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://example.com/docs/intro.md', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://example.com/docs/a/b', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://example.com/blog/post', policy).allowed).toBe(false);
    expect(checkUrlAllowed('https://example.com/docs', policy).allowed).toBe(false);
  });

  test('a full origin rule matches any path', () => {
    const policy = policyFrom({ allowedOrigins: ['https://example.com'] });

    expect(checkUrlAllowed('https://example.com/', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://example.com/a/b?c=d', policy).allowed).toBe(true);
    expect(checkUrlAllowed('http://example.com/', policy).allowed).toBe(false);
    expect(checkUrlAllowed('https://other.com/', policy).allowed).toBe(false);
  });

  test('blocked rules win over allowed rules', () => {
    const policy = policyFrom({
      allowedOrigins: ['https://example.com/*'],
      blockedOrigins: ['https://example.com/admin/*'],
    });

    expect(checkUrlAllowed('https://example.com/public', policy).allowed).toBe(true);
    const blocked = checkUrlAllowed('https://example.com/admin/users', policy);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toContain('blocked');
  });

  test('blocked rules apply even when no allowed list is configured', () => {
    const policy = policyFrom({ blockedOrigins: ['*.ads.example.com'] });

    expect(checkUrlAllowed('https://cdn.ads.example.com/banner', policy).allowed).toBe(false);
    expect(checkUrlAllowed('https://example.com/', policy).allowed).toBe(true);
  });

  test('denies non-http(s) URLs when any rule is configured', () => {
    const policy = policyFrom({ allowedOrigins: ['https://example.com/*'] });

    for (const url of [
      'chrome://settings',
      'about:blank',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
      'blob:https://example.com/uuid',
    ]) {
      const result = checkUrlAllowed(url, policy);
      expect(result.allowed).toBe(false);
      expect(result.reason).toBeDefined();
    }
  });

  test('allows non-http(s) URLs when no rules are configured', () => {
    const policy = policyFrom({});

    expect(checkUrlAllowed('chrome://settings', policy).allowed).toBe(true);
    expect(checkUrlAllowed('about:blank', policy).allowed).toBe(true);
    expect(checkUrlAllowed('https://anything.example.org/', policy).allowed).toBe(true);
  });

  test('rejects malformed URLs when rules are configured', () => {
    const policy = policyFrom({ allowedOrigins: ['https://example.com/*'] });
    const result = checkUrlAllowed('not a url', policy);

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('Invalid URL');
  });

  test('rules with an explicit non-http scheme never match http(s) URLs', () => {
    const policy = policyFrom({ blockedOrigins: ['file:///etc/passwd'] });

    expect(checkUrlAllowed('https://example.com/', policy).allowed).toBe(true);
    expect(checkUrlAllowed('file:///etc/passwd', policy).allowed).toBe(false);
  });

  test('path rules are case-insensitive like the userscript runtime matcher', () => {
    const allowed = policyFrom({ allowedOrigins: ['https://example.com/Docs/*'] });
    expect(checkUrlAllowed('https://example.com/docs/intro', allowed).allowed).toBe(true);

    const blocked = policyFrom({ blockedOrigins: ['https://example.com/Admin/*'] });
    expect(checkUrlAllowed('https://example.com/admin/users', blocked).allowed).toBe(false);
  });
});

describe('match pattern policy helpers', () => {
  test('host wildcard intersection follows suffix relations and only fails closed on partial wildcards', () => {
    expect(originRuleIntersectsHostWildcard('https://*.allowed.example/*', 'tracker.example')).toBe(
      false,
    );
    expect(originRuleIntersectsHostWildcard('https://*.example.com/*', 'sub.example.com')).toBe(
      true,
    );
    expect(originRuleIntersectsHostWildcard('https://*.sub.example.com/*', 'example.com')).toBe(
      true,
    );
    expect(
      originRuleIntersectsHostWildcard('https://foo*.tracker.example/*', 'tracker.example'),
    ).toBe(true);
    expect(originRuleIntersectsHostWildcard('https://other.example/*', 'tracker.example')).toBe(
      false,
    );
  });

  test('port-pinned rules intersect no-port patterns but never cover them', () => {
    const exactPattern = {
      scheme: 'https',
      host: 'example.com',
      pathPattern: '/*',
    };
    expect(originRuleIntersectsMatchPattern('https://example.com:8443/*', exactPattern)).toBe(true);
    expect(originRuleCoversMatchPattern('https://example.com:8443/*', exactPattern)).toBe(false);
    expect(originRuleIntersectsMatchPattern('https://other.example:8443/*', exactPattern)).toBe(
      false,
    );
    expect(originRuleCoversMatchPattern('https://example.com/*', exactPattern)).toBe(true);

    const wildcardPattern = { ...exactPattern, hostWildcard: true };
    expect(originRuleIntersectsMatchPattern('https://*.example.com:8443/*', wildcardPattern)).toBe(
      true,
    );
    expect(originRuleCoversMatchPattern('https://*.example.com:8443/*', wildcardPattern)).toBe(
      false,
    );
  });

  test('wildcard host requires full apex coverage in addition to subtree coverage', () => {
    const wildcardPattern = {
      scheme: 'https',
      host: 'example.com',
      pathPattern: '/*',
      hostWildcard: true,
    };
    const apexPattern = { ...wildcardPattern, hostWildcard: false };

    expect(originRuleCoversMatchPattern('https://*.example.com/*', apexPattern)).toBe(false);
    expect(originRuleCoversMatchPattern('https://example.com/*', apexPattern)).toBe(true);
    expect(originRuleCoversMatchPattern('https://example.com/', apexPattern)).toBe(false);
    expect(originRuleCoversMatchPattern('https://*.example.com/*', wildcardPattern)).toBe(true);
  });
});

describe('checkToolAllowed', () => {
  test('read-only mode permits safe tools and denies mutating ones', () => {
    const policy = policyFrom({ readOnly: true });

    expect(checkToolAllowed('chrome_read_page', policy).allowed).toBe(true);
    expect(checkToolAllowed('get_windows_and_tabs', policy).allowed).toBe(true);
    expect(checkToolAllowed('chrome_history', policy).allowed).toBe(true);
    expect(checkToolAllowed('chrome_bookmark_search', policy).allowed).toBe(true);
    // Screenshots return an image block and are safe when savePng is off.
    expect(READ_ONLY_SAFE_TOOLS.has('chrome_screenshot')).toBe(true);
    expect(checkToolAllowed('chrome_screenshot', policy).allowed).toBe(true);
    // Side-effecting tools are excluded from the default read-only surface.
    expect(checkToolAllowed('chrome_network_capture', policy).allowed).toBe(false);
    expect(checkToolAllowed('chrome_print_pdf', policy).allowed).toBe(false);
    expect(checkToolAllowed('performance_start_trace', policy).allowed).toBe(false);
    expect(checkToolAllowed('performance_stop_trace', policy).allowed).toBe(false);
    expect(checkToolAllowed('performance_analyze_insight', policy).allowed).toBe(false);

    const denied = checkToolAllowed('chrome_navigate', policy);
    expect(denied.allowed).toBe(false);
    expect(denied.reason).toContain('read-only');
  });

  test('chrome_screenshot allowedTools interactions and disabledTools override', () => {
    const base = policyFrom({ readOnly: true });
    expect(checkToolAllowed('chrome_screenshot', base).allowed).toBe(true);

    const allowed = policyFrom({ readOnly: true, allowedTools: ['chrome_screenshot'] });
    expect(checkToolAllowed('chrome_screenshot', allowed).allowed).toBe(true);

    const disabled = policyFrom({ readOnly: true, disabledTools: ['chrome_screenshot'] });
    expect(checkToolAllowed('chrome_screenshot', disabled).allowed).toBe(false);

    const wildcardDisabled = policyFrom({
      readOnly: true,
      allowedTools: ['chrome_screenshot'],
      disabledTools: ['chrome_screen*'],
    });
    expect(checkToolAllowed('chrome_screenshot', wildcardDisabled).allowed).toBe(false);
  });

  test('allowedTools opts side-effecting tools back in for read-only mode', () => {
    const policy = policyFrom({
      readOnly: true,
      allowedTools: ['chrome_network_capture', 'chrome_print_pdf'],
    });
    expect(checkToolAllowed('chrome_network_capture', policy).allowed).toBe(true);
    expect(checkToolAllowed('chrome_print_pdf', policy).allowed).toBe(true);
  });

  test('chrome_background_browser is not in the read-only safe set', () => {
    expect(READ_ONLY_SAFE_TOOLS.has('chrome_background_browser')).toBe(false);

    const policy = policyFrom({ readOnly: true });
    expect(checkToolAllowed('chrome_background_browser', policy).allowed).toBe(false);
  });

  test('allowedTools adds to the read-only safe set', () => {
    const policy = policyFrom({ readOnly: true, allowedTools: ['chrome_navigate'] });

    expect(checkToolAllowed('chrome_navigate', policy).allowed).toBe(true);
    expect(checkToolAllowed('chrome_evaluate', policy).allowed).toBe(false);
  });

  test('disabledTools wildcard always wins, even over safe/allowed tools', () => {
    const policy = policyFrom({
      readOnly: true,
      allowedTools: ['chrome_navigate'],
      disabledTools: ['chrome_network_*', 'chrome_navigate'],
    });

    expect(checkToolAllowed('chrome_network_request', policy).allowed).toBe(false);
    expect(checkToolAllowed('chrome_network_capture', policy).allowed).toBe(false);
    expect(checkToolAllowed('chrome_navigate', policy).allowed).toBe(false);
    expect(checkToolAllowed('chrome_read_page', policy).allowed).toBe(true);

    // The wildcard only denies names sharing the literal prefix.
    const prefixPolicy = policyFrom({ disabledTools: ['chrome_network_*'] });
    expect(checkToolAllowed('chrome_net', prefixPolicy).allowed).toBe(true);
  });

  test('disabledTools wildcard denies outside read-only mode too', () => {
    const policy = policyFrom({ disabledTools: ['chrome_network_*'] });

    expect(policy.readOnly).toBe(false);
    expect(checkToolAllowed('chrome_network_request', policy).allowed).toBe(false);
    expect(checkToolAllowed('chrome_read_page', policy).allowed).toBe(true);
  });

  test('a bare "*" disables every tool', () => {
    const policy = policyFrom({ disabledTools: ['*'] });

    expect(checkToolAllowed('chrome_read_page', policy).allowed).toBe(false);
    expect(checkToolAllowed('get_windows_and_tabs', policy).allowed).toBe(false);
  });

  test('non-read-only policy allows unlisted tools', () => {
    const policy = policyFrom({});

    expect(policy.enabled).toBe(false);
    expect(checkToolAllowed('chrome_navigate', policy).allowed).toBe(true);
  });
});

describe('loadSecurityPolicy', () => {
  test('reads security settings from a config file and reports the source', () => {
    const dir = makeTempDir();
    const configPath = writeConfig(dir, {
      security: {
        allowedOrigins: ['https://example.com/*'],
        blockedOrigins: ['https://example.com/admin/*'],
        readOnly: true,
        allowedTools: ['chrome_navigate'],
        disabledTools: ['chrome_network_*'],
      },
    });

    const policy = loadSecurityPolicy({}, { configPath });

    expect(policy.source).toBe(configPath);
    expect(policy.originRules.allowed).toEqual(['https://example.com/*']);
    expect(policy.originRules.blocked).toEqual(['https://example.com/admin/*']);
    expect(policy.readOnly).toBe(true);
    expect(policy.allowedTools).toEqual(['chrome_navigate']);
    expect(policy.disabledTools).toEqual(['chrome_network_*']);
    expect(policy.enabled).toBe(true);
  });

  test('resolves the default path from homeDir', () => {
    const home = makeTempDir();
    const configDir = path.join(home, '.config', 'chrome-mcp-plus');
    fs.mkdirSync(configDir, { recursive: true });
    const configPath = path.join(configDir, 'config.json');
    fs.writeFileSync(configPath, JSON.stringify({ security: { readOnly: true } }), 'utf8');

    const policy = loadSecurityPolicy({}, { homeDir: home });

    expect(policy.source).toBe(configPath);
    expect(policy.readOnly).toBe(true);
    expect(policy.enabled).toBe(true);
  });

  test('overrides replace file arrays instead of merging', () => {
    const dir = makeTempDir();
    const configPath = writeConfig(dir, {
      security: {
        allowedOrigins: ['https://file.example.com/*'],
        blockedOrigins: ['https://file.example.com/blocked/*'],
        disabledTools: ['chrome_network_*'],
        readOnly: true,
      },
    });

    const policy = loadSecurityPolicy(
      {
        allowedOrigins: ['https://override.example.com/*'],
        disabledTools: [],
        readOnly: false,
      },
      { configPath },
    );

    // Arrays replace wholesale; the explicit empty array clears the file value.
    expect(policy.originRules.allowed).toEqual(['https://override.example.com/*']);
    expect(policy.originRules.blocked).toEqual(['https://file.example.com/blocked/*']);
    expect(policy.disabledTools).toEqual([]);
    expect(policy.readOnly).toBe(false);
    // blockedOrigins from the file still enables the policy.
    expect(policy.enabled).toBe(true);
  });

  test('tolerates invalid JSON and missing files', () => {
    const dir = makeTempDir();
    const invalidPath = writeConfig(dir, '{ this is not json');

    const logs: string[] = [];
    const invalid = loadSecurityPolicy({}, { configPath: invalidPath, log: (m) => logs.push(m) });
    expect(invalid.source).toBeNull();
    expect(invalid.enabled).toBe(false);
    expect(invalid.readOnly).toBe(false);
    expect(invalid.originRules.allowed).toEqual([]);
    expect(logs.length).toBeGreaterThan(0);

    const missing = loadSecurityPolicy({}, { configPath: path.join(dir, 'does-not-exist.json') });
    expect(missing.source).toBeNull();
    expect(missing.enabled).toBe(false);
  });

  test('ignores non-array / non-string / non-boolean values', () => {
    const dir = makeTempDir();
    const configPath = writeConfig(dir, {
      security: {
        allowedOrigins: 'https://example.com',
        blockedOrigins: [42, '  ', 'https://blocked.example.com', null],
        readOnly: 'yes',
        disabledTools: { not: 'an array' },
      },
    });

    const policy = loadSecurityPolicy({}, { configPath });

    expect(policy.originRules.allowed).toEqual([]);
    expect(policy.originRules.blocked).toEqual(['https://blocked.example.com']);
    expect(policy.readOnly).toBe(false);
    expect(policy.disabledTools).toEqual([]);
  });

  test('a config without a security object yields defaults but records the source', () => {
    const dir = makeTempDir();
    const configPath = writeConfig(dir, { unrelated: true });

    const policy = loadSecurityPolicy({}, { configPath });

    expect(policy.source).toBe(configPath);
    expect(policy.enabled).toBe(false);
  });

  test('ignores a non-object config root', () => {
    const dir = makeTempDir();
    const configPath = writeConfig(dir, '[]');

    const logs: string[] = [];
    const policy = loadSecurityPolicy({}, { configPath, log: (m) => logs.push(m) });

    expect(policy.source).toBeNull();
    expect(policy.enabled).toBe(false);
    expect(logs.length).toBeGreaterThan(0);
  });

  test('logs and falls back when the config path cannot be read', () => {
    const dir = makeTempDir();

    const logs: string[] = [];
    // A directory path makes readFileSync throw EISDIR (non-ENOENT).
    const policy = loadSecurityPolicy({}, { configPath: dir, log: (m) => logs.push(m) });

    expect(policy.source).toBeNull();
    expect(policy.enabled).toBe(false);
    expect(logs.some((message) => message.includes('cannot read'))).toBe(true);
  });
});

describe('summarizePolicy', () => {
  test('produces a JSON-safe snapshot', () => {
    const policy = policyFrom({
      allowedOrigins: ['https://example.com/*'],
      readOnly: true,
      disabledTools: ['chrome_network_*'],
    });

    const summary = summarizePolicy(policy);
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
    expect(summary.readOnly).toBe(true);
    expect(summary.allowedOrigins).toEqual(['https://example.com/*']);
    expect(summary.disabledTools).toEqual(['chrome_network_*']);
  });
});
