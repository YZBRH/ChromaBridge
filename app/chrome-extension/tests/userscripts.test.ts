// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_USER_SCRIPT_FILES,
  buildUserScriptFromMarker,
  DEFAULT_USER_SCRIPTS,
  matchPatternToRegExp,
  normalizeUserScripts,
  parseUserScriptFile,
  serializeUserScriptFile,
  sortUserScripts,
  userScriptMatchesUrl,
  wrapUserScriptCode,
  type UserScript,
} from 'chromabridge-shared';

function script(partial: Partial<UserScript>): UserScript {
  return {
    id: 's1',
    name: 's1',
    enabled: true,
    order: 10,
    runAt: 'document_idle',
    matchType: 'pattern',
    matchValue: '',
    code: 'window.__x=1;',
    ...partial,
  };
}

describe('user scripts', () => {
  it('sorts by ascending order and keeps ties stable', () => {
    const sorted = sortUserScripts([
      script({ id: 'b', name: 'b', order: 20 }),
      script({ id: 'a', name: 'a', order: 10 }),
      script({ id: 'c', name: 'c', order: 10 }),
    ]);
    expect(sorted.map((s) => s.id)).toEqual(['a', 'c', 'b']);
  });

  it('matches CSDN match patterns including subdomains but not lookalikes', () => {
    const re = matchPatternToRegExp('*://*.csdn.net/*')!;
    expect(re.test('https://blog.csdn.net/foo/article/details/1')).toBe(true);
    expect(re.test('https://passport.csdn.net/login')).toBe(true);
    expect(re.test('https://csdn.net/')).toBe(true);
    expect(re.test('https://notcsdn.net/')).toBe(false);
    expect(re.test('https://evil-csdn.net/')).toBe(false);

    const s = script({ matchType: 'pattern', matchValue: '*://*.csdn.net/*' });
    expect(userScriptMatchesUrl(s, 'https://blog.csdn.net/x')).toBe(true);
  });

  it('supports contains, regex, manual and disabled states', () => {
    expect(
      userScriptMatchesUrl(
        script({ matchType: 'contains', matchValue: '/article/' }),
        'https://example.com/article/1',
      ),
    ).toBe(true);
    expect(
      userScriptMatchesUrl(
        script({ matchType: 'regex', matchValue: '^https://a\\.test/' }),
        'https://a.test/x',
      ),
    ).toBe(true);
    expect(userScriptMatchesUrl(script({ matchType: 'manual' }), 'https://a.test/')).toBe(false);
    expect(
      userScriptMatchesUrl(
        script({ enabled: false, matchType: 'pattern', matchValue: '*://*/*' }),
        'https://a.test/',
      ),
    ).toBe(false);
  });

  it('wraps code with the URL condition and error isolation', () => {
    const wrapped = wrapUserScriptCode(
      script({ name: 'demo', matchType: 'contains', matchValue: '/x', code: 'window.__ok=1;' }),
    );
    // The guard is generated from compiled matchers rather than a literal
    // substring test: it reads location.href and calls R.some over the rules.
    expect(wrapped).toContain('location.href');
    expect(wrapped).toContain('R.some');
    expect(wrapped).toContain('\\/x');
    expect(wrapped).toContain('window.__ok=1;');
    expect(wrapped).toContain('catch (e)');
    expect(wrapped).toContain('__cmpUsToast');
    expect(wrapped).toContain('已匹配并完成执行');
    expect(() => new Function(wrapped)).not.toThrow();

    // Silent mode keeps the URL guard and error isolation but drops the toast.
    const silentWrapped = wrapUserScriptCode(
      script({ name: 'demo', matchType: 'contains', matchValue: '/x', code: 'window.__ok=1;' }),
      { silent: true },
    );
    expect(silentWrapped).not.toContain('__cmpUsToast');
    expect(silentWrapped).toContain('location.href');
    expect(silentWrapped).toContain('R.some');
    expect(silentWrapped).toContain('window.__ok=1;');
    expect(silentWrapped).toContain('catch (e)');
    expect(() => new Function(silentWrapped)).not.toThrow();
  });

  it('ships a disabled-by-default CSDN preset with popup and login handling', () => {
    const preset = DEFAULT_USER_SCRIPTS.find((s) => s.id === 'builtin-csdn-clean');
    expect(preset).toBeTruthy();
    expect(preset!.enabled).toBe(false);
    expect(preset!.matchValue).toBe('*://*.csdn.net/*');
    expect(preset!.source).toBe('builtin');
    expect(preset!.namespace).toBe('chrome-mcp-plus');
    expect(preset!.version).toBe('1.0.0');
    expect(preset!.description).toContain('CSDN');
    expect(preset!.grants).toBeUndefined();
    expect(preset!.allFrames).toBe(false);
    expect(preset!.code).toContain('passport.csdn.net');
    expect(preset!.code).toContain('hide-article-box');
    expect(preset!.code).toContain('MutationObserver');
    // Ad selectors verified on blog article / blog home / www home / search.
    expect(preset!.code).toContain('[id^="kp_box"]');
    expect(preset!.code).toContain('.simple-ad-slot');
    expect(preset!.code).toContain('#csdn-scratch-ad');
    expect(preset!.code).toContain('#csdn-1024-ad');
    expect(preset!.code).toContain('.csdn-vip-motion');
    expect(preset!.code).toContain('kunpeng-sc');
    expect(preset!.code).toContain('download.csdn.net');
    // Code-block copy hook: replace "登录复制" with a real copy and stop
    // CSDN's copy analytics listeners.
    expect(preset!.code).toContain('.hljs-button');
    expect(preset!.code).toContain('登录复制');
    expect(preset!.code).toContain('copyToClipboard');
    expect(preset!.code).toContain('stopImmediatePropagation');
    expect(() => new Function(preset!.code)).not.toThrow();
  });

  it('ships a disabled copy-unlock preset for all sites', () => {
    const preset = DEFAULT_USER_SCRIPTS.find((s) => s.id === 'builtin-copy-unlock');
    expect(preset).toBeTruthy();
    expect(preset!.enabled).toBe(false);
    expect(preset!.matchValue).toBe('*://*/*');
    expect(preset!.runAt).toBe('document_start');
    expect(preset!.source).toBe('builtin');
    expect(preset!.version).toBe('1.0.0');
    expect(preset!.grants).toBeUndefined();
    expect(preset!.allFrames).toBe(false);
    expect(preset!.code).toContain('user-select:text!important');
    expect(preset!.code).toContain('stopImmediatePropagation');
    expect(preset!.code).toContain('__cmp_copy_tip_host');
    expect(preset!.code).toContain('navigator.clipboard');
    expect(preset!.code).toContain('beforecopy');
    expect(() => new Function(preset!.code)).not.toThrow();
  });

  it('generates a user script from an element marker action', () => {
    const script = buildUserScriptFromMarker({
      id: 'm1',
      name: '登录弹窗',
      url: 'https://blog.example.com/a',
      origin: 'https://blog.example.com',
      host: 'blog.example.com',
      path: '/a',
      matchType: 'host',
      selector: '.login-modal',
      selectorType: 'css',
      scriptAction: 'hide',
      scriptValue: '',
    });
    expect(script).toBeTruthy();
    expect(script!.id).toBe('marker-m1');
    expect(script!.name).toBe('标注: 登录弹窗');
    expect(script!.matchType).toBe('pattern');
    expect(script!.matchValue).toBe('*://blog.example.com/*');
    expect(script!.code).toContain('.login-modal');
    expect(script!.code).toContain("ACTION === 'hide'");
    expect(() => new Function(script!.code)).not.toThrow();
    // A marker host rule must also match non-default ports.
    expect(userScriptMatchesUrl(script!, 'https://blog.example.com:8443/a')).toBe(true);

    expect(
      buildUserScriptFromMarker({
        id: 'm2',
        name: 'x',
        url: 'https://a.test/',
        origin: 'https://a.test',
        host: 'a.test',
        path: '/',
        matchType: 'prefix',
        selector: '//div[@id="x"]',
        selectorType: 'xpath',
        scriptAction: 'remove',
      })!.matchType,
    ).toBe('contains');

    expect(
      buildUserScriptFromMarker({
        id: 'm3',
        name: 'x',
        url: 'https://a.test/',
        origin: 'https://a.test',
        host: 'a.test',
        path: '/',
        matchType: 'prefix',
        selector: '#x',
      }),
    ).toBeNull();
  });

  it('normalizes malformed stored data', () => {
    const normalized = normalizeUserScripts([
      { id: 'x', name: '', order: 'oops', matchType: 'nope', runAt: 'nope', code: 1 },
      null,
      { id: 'y', name: 'Y', matchType: 'manual', code: 'a' },
    ]);
    expect(normalized).toHaveLength(2);
    expect(normalized[0].name).toBe('x');
    expect(normalized[0].order).toBe(100);
    expect(normalized[0].matchType).toBe('manual');
    expect(normalized[1].name).toBe('Y');
  });

  it('authors both built-in presets as parseable .user.js files', () => {
    expect(BUILTIN_USER_SCRIPT_FILES).toHaveLength(2);
    for (const file of BUILTIN_USER_SCRIPT_FILES) {
      const parsed = parseUserScriptFile(file.content);
      expect(parsed.warnings).toEqual([]);
      expect(parsed.meta.name).toBeTruthy();
      expect(parsed.meta.matches.length).toBeGreaterThan(0);
      expect(parsed.meta.grants).toEqual([]);
      expect(parsed.meta.version).toBe('1.0.0');
      expect(parsed.code.length).toBeGreaterThan(500);

      const preset = DEFAULT_USER_SCRIPTS.find((s) => s.id === file.id);
      expect(preset).toBeTruthy();
      const exported = serializeUserScriptFile(preset!);
      const reparsed = parseUserScriptFile(exported);
      expect(reparsed.meta.name).toBe(parsed.meta.name);
      expect(reparsed.meta.matches).toEqual(parsed.meta.matches);
      expect(reparsed.meta.runAt).toBe(parsed.meta.runAt);
      expect(reparsed.code).toBe(parsed.code);
    }
  });
});
