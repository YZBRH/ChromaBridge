// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  buildGmShimCode,
  canonicalGmGrants,
  matchPatternToRegExp,
  userScriptHasGmGrant,
  userScriptHasUsableInclude,
  userScriptMatchesUrl,
  userScriptRegistrationPatterns,
  wrapUserScriptCode,
  type UserScript,
} from 'chromabridge-shared';

function makeScript(partial: Partial<UserScript> = {}): UserScript {
  return {
    id: 's1',
    name: 's1',
    enabled: true,
    order: 10,
    runAt: 'document_idle',
    matchType: 'pattern',
    matchValue: '',
    code: 'window.__x = 1;',
    ...partial,
  };
}

describe('userScriptMatchesUrl', () => {
  it('matches any of multiple @match patterns', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: 'https://a.test/*\nhttps://b.test/*',
    });
    expect(userScriptMatchesUrl(script, 'https://a.test/x')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://b.test/y')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://c.test/z')).toBe(false);
  });

  it('matches @include globs and /regex/ rules', () => {
    const glob = makeScript({
      matchType: 'pattern',
      matchValue: '',
      includes: ['*://*.example.com/*'],
    });
    expect(userScriptMatchesUrl(glob, 'https://api.example.com/x')).toBe(true);
    expect(userScriptMatchesUrl(glob, 'https://example.com/x')).toBe(true);
    expect(userScriptMatchesUrl(glob, 'https://other.test/x')).toBe(false);

    const regex = makeScript({
      matchType: 'pattern',
      matchValue: '',
      includes: [String.raw`/\/api\//`],
    });
    expect(userScriptMatchesUrl(regex, 'https://a.test/api/users')).toBe(true);
    expect(userScriptMatchesUrl(regex, 'https://a.test/web')).toBe(false);
  });

  it('lets @exclude win over includes', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: '*://*/*',
      excludes: ['https://blocked.test/*'],
    });
    expect(userScriptMatchesUrl(script, 'https://allowed.test/x')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://blocked.test/x')).toBe(false);
  });

  it('lets @exclude-match patterns win over includes', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: '*://*/*',
      excludeMatches: ['https://private.test/*'],
    });
    expect(userScriptMatchesUrl(script, 'https://public.test/x')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://private.test/x')).toBe(false);
  });

  it('never matches disabled or manual scripts', () => {
    expect(userScriptMatchesUrl(makeScript({ matchType: 'manual' }), 'https://a.test/')).toBe(
      false,
    );
    expect(
      userScriptMatchesUrl(
        makeScript({ enabled: false, matchType: 'pattern', matchValue: '*://*/*' }),
        'https://a.test/',
      ),
    ).toBe(false);
  });

  it('keeps legacy contains and regex matching working', () => {
    expect(
      userScriptMatchesUrl(
        makeScript({ matchType: 'contains', matchValue: '/article/' }),
        'https://e.test/article/1',
      ),
    ).toBe(true);
    expect(
      userScriptMatchesUrl(
        makeScript({ matchType: 'regex', matchValue: String.raw`^https://a\.test/` }),
        'https://a.test/x',
      ),
    ).toBe(true);
    expect(
      userScriptMatchesUrl(
        makeScript({ matchType: 'pattern', matchValue: 'https://a.test/*' }),
        'https://a.test/x',
      ),
    ).toBe(true);
  });

  it('unions legacy match with includes', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: 'https://legacy.test/*',
      includes: ['https://included.test/*'],
    });
    expect(userScriptMatchesUrl(script, 'https://legacy.test/a')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://included.test/a')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://nope.test/a')).toBe(false);
  });
});

describe('userScriptRegistrationPatterns', () => {
  it('returns the specific @match list when every rule is a Chrome pattern', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: 'https://a.test/*\nhttps://b.test/*',
    });
    expect(userScriptRegistrationPatterns(script)).toEqual([
      'https://a.test/*',
      'https://b.test/*',
    ]);
  });

  it('falls back to broad http/https when a regex @include cannot be registered', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: 'https://a.test/*',
      includes: [String.raw`/\/api\//`],
    });
    expect(userScriptRegistrationPatterns(script)).toEqual(['http://*/*', 'https://*/*']);
  });

  it('falls back to broad http/https for legacy contains and regex scripts', () => {
    expect(
      userScriptRegistrationPatterns(
        makeScript({ matchType: 'contains', matchValue: '/article/' }),
      ),
    ).toEqual(['http://*/*', 'https://*/*']);
    expect(
      userScriptRegistrationPatterns(
        makeScript({ matchType: 'regex', matchValue: String.raw`^https://a\.test/` }),
      ),
    ).toEqual(['http://*/*', 'https://*/*']);
  });

  it('registers nothing for a manual script', () => {
    expect(userScriptRegistrationPatterns(makeScript({ matchType: 'manual' }))).toEqual([]);
  });
});

describe('wrapUserScriptCode', () => {
  it('omits the GM bridge when the script has no grants', () => {
    const wrapped = wrapUserScriptCode(makeScript({ code: 'window.__x = 1;' }));
    expect(wrapped).not.toContain('__cmpUsGm');
    expect(wrapped).toContain('window.__x = 1;');
  });

  it('injects GM_getValue, GM_xmlhttpRequest and the storage init when granted', () => {
    const wrapped = wrapUserScriptCode(
      makeScript({
        grants: ['GM_getValue', 'GM_xmlhttpRequest'],
        code: 'window.__gm = 1;',
      }),
    );
    expect(wrapped).toContain('GM_getValue');
    expect(wrapped).toContain('GM_xmlhttpRequest');
    expect(wrapped).toContain('await __cmpUsGmInit()');
  });

  it('drops the URL guard when enforceUrl is false', () => {
    const script = makeScript({ matchType: 'pattern', matchValue: '*://*/*' });
    expect(wrapUserScriptCode(script)).toContain('location.href');
    expect(wrapUserScriptCode(script, { enforceUrl: false })).not.toContain('location.href');
  });

  it('drops the completion toast when silent is set', () => {
    expect(wrapUserScriptCode(makeScript())).toContain('__cmpUsToast');
    expect(wrapUserScriptCode(makeScript(), { silent: true })).not.toContain('__cmpUsToast');
  });

  it('produces parseable code with and without the GM shim', () => {
    const plain = makeScript({ code: 'window.__x = 1;' });
    const withGm = makeScript({
      grants: ['GM_getValue', 'GM_xmlhttpRequest'],
      code: 'window.__gm = GM_getValue("k", 0);',
    });

    expect(() => new Function(wrapUserScriptCode(plain))).not.toThrow();
    expect(() => new Function(wrapUserScriptCode(withGm))).not.toThrow();
    expect(() => new Function(buildGmShimCode(withGm))).not.toThrow();
  });
});

describe('GM shim compatibility surface', () => {
  it('exposes value change listeners, downloads and a Tampermonkey identity', () => {
    const script = makeScript({
      grants: ['GM_getValue', 'GM_addValueChangeListener', 'GM_download'],
      code: 'window.__gm = true;',
    });
    const shim = buildGmShimCode(script, { extensionVersion: '9.9.9' });
    expect(shim).toContain('GM_addValueChangeListener');
    expect(shim).toContain('GM_removeValueChangeListener');
    expect(shim).toContain('GM_download');
    expect(shim).toContain("data.kind === 'value'");
    expect(shim).toContain("data.kind === 'download'");
    expect(shim).toContain('"scriptHandler":"Tampermonkey"');
    expect(shim).toContain('"downloadMode":"browser"');
    expect(() => new Function(shim)).not.toThrow();
  });

  it('exposes resources, cookies, tabs, notifications, webRequest and the GM promise namespace', () => {
    const script = makeScript({
      grants: [
        'GM_getResourceText',
        'GM_getResourceURL',
        'GM_cookie',
        'GM_getTab',
        'GM_saveTab',
        'GM_getTabs',
        'GM_notification',
        'GM_openInTab',
        'GM_webRequest',
        'GM_xmlhttpRequest',
      ],
      code: 'window.__gm = true;',
    });
    const shim = buildGmShimCode(script, {
      extensionVersion: '9.9.9',
      resources: {
        icon: { url: 'data:image/png;base64,AAAA', mime: 'image/png', base64: 'AAAA' },
      },
    });
    for (const api of [
      'GM_getResourceText',
      'GM_getResourceURL',
      'GM_cookie',
      'GM_getTab',
      'GM_saveTab',
      'GM_getTabs',
      'GM_webRequest',
      'const GM = {',
      "data.kind === 'notification'",
      "data.kind === 'tab'",
      "data.kind === 'webrequest'",
      "data.kind === 'xhr'",
    ]) {
      expect(shim).toContain(api);
    }
    expect(shim).toContain('data:image/png;base64,AAAA');
    expect(() => new Function(shim)).not.toThrow();
  });

  it('exposes batch storage, urlchange, richer GM_info and modern grants', () => {
    const script = makeScript({
      grants: ['GM.getValue', 'GM.setValue', 'GM_getValues', 'GM_setValues', 'GM_deleteValues'],
      code: 'window.__gm = true;',
      homepage: 'https://example.com/home',
      icon: 'https://example.com/icon.png',
      requires: ['https://cdn.example.com/lib.js'],
      resources: [{ name: 'txt', url: 'https://example.com/txt' }],
      excludeMatches: ['https://private.test/*'],
    });
    const shim = buildGmShimCode(script, { extensionVersion: '9.9.9' });
    for (const api of [
      'GM_getValues',
      'GM_setValues',
      'GM_deleteValues',
      'window.onurlchange',
      '__cmpUsUrlSubs',
      'scriptMetaStr',
      'scriptWillUpdate',
      'userAgentData',
    ]) {
      expect(shim).toContain(api);
    }
    // Modern GM.* grants are canonicalised so legacy feature gates still work.
    expect(shim).toContain('"GM_getValue"');
    expect(shim).toContain('exclude-match');
    expect(() => new Function(shim)).not.toThrow();
  });
});

describe('Tampermonkey host wildcards', () => {
  it('matches *://*iwara*/* against iwara hosts only', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: '',
      includes: ['*://*iwara*/*'],
      code: '1;',
    });
    expect(userScriptMatchesUrl(script, 'https://www.iwara.tv/video/abc')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://sub.iwara.ai/')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://notiwara.example.com/')).toBe(true);
    expect(userScriptMatchesUrl(script, 'https://example.com/')).toBe(false);
  });
});

describe('Chrome-registration-safe patterns', () => {
  it('falls back to broad registration for Tampermonkey host wildcards', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: '',
      includes: ['*://*iwara*/*'],
    });
    expect(userScriptRegistrationPatterns(script)).toEqual(['http://*/*', 'https://*/*']);
  });

  it('falls back to broad registration for patterns with ports', () => {
    const script = makeScript({ matchValue: 'http://127.0.0.1:8080/*' });
    expect(userScriptRegistrationPatterns(script)).toEqual(['http://*/*', 'https://*/*']);
  });

  it('keeps patterns Chrome can register unchanged', () => {
    const script = makeScript({ matchValue: 'https://example.com/*' });
    expect(userScriptRegistrationPatterns(script)).toEqual(['https://example.com/*']);
  });
});

describe('match patterns without an explicit port', () => {
  it('treats an omitted port as a wildcard for literal hosts', () => {
    const re = matchPatternToRegExp('https://example.com/*')!;
    expect(re.test('https://example.com/x')).toBe(true);
    expect(re.test('https://example.com:8443/x')).toBe(true);
    expect(re.test('https://example.com.evil.test/x')).toBe(false);
  });

  it('treats an omitted port as a wildcard for leading-wildcard hosts', () => {
    const re = matchPatternToRegExp('*://*.example.com/*')!;
    expect(re.test('https://api.example.com:8443/x')).toBe(true);
    expect(re.test('http://example.com:8080/x')).toBe(true);
    expect(re.test('https://notexample.com:8080/x')).toBe(false);
  });

  it('keeps an explicit port exact', () => {
    const re = matchPatternToRegExp('http://127.0.0.1:8080/*')!;
    expect(re.test('http://127.0.0.1:8080/x')).toBe(true);
    expect(re.test('http://127.0.0.1:9090/x')).toBe(false);
  });
});

describe('fail-closed match validation', () => {
  it('registers nothing and injects an unconditional guard for unusable patterns', () => {
    for (const value of ['example.com', '*', '<all_urls>', '', '   ']) {
      const script = makeScript({ matchType: 'pattern', matchValue: value });
      expect(userScriptHasUsableInclude(script)).toBe(false);
      expect(userScriptRegistrationPatterns(script)).toEqual([]);
      const wrapped = wrapUserScriptCode(script);
      expect(wrapped).toContain('if (!(false)) return;');
    }
  });

  it('registers nothing for a malformed @include regex', () => {
    const script = makeScript({
      matchType: 'pattern',
      matchValue: '',
      includes: ['/[/'],
    });
    expect(userScriptHasUsableInclude(script)).toBe(false);
    expect(userScriptRegistrationPatterns(script)).toEqual([]);
    expect(wrapUserScriptCode(script)).toContain('if (!(false)) return;');
  });

  it('still registers an explicit all-URLs wildcard pattern', () => {
    const script = makeScript({ matchType: 'pattern', matchValue: '*://*/*' });
    expect(userScriptHasUsableInclude(script)).toBe(true);
    expect(userScriptRegistrationPatterns(script)).toEqual(['*://*/*']);
  });
});

describe('canonical GM grants', () => {
  it('normalises GM.* grants to GM_* in the shim and for SW checks', () => {
    const script = makeScript({ grants: ['GM.download', 'GM.getValue'] });
    expect(canonicalGmGrants(script)).toEqual(['GM_download', 'GM_getValue']);
    expect(userScriptHasGmGrant(script, 'GM_download')).toBe(true);
    expect(userScriptHasGmGrant(script, 'GM_setValue')).toBe(false);
    const shim = buildGmShimCode(script);
    expect(shim).toContain('"GM_download"');
    expect(shim).toContain('"GM_getValue"');
  });

  it('keeps every GM function closure-scoped instead of exposing it on window', () => {
    const shim = buildGmShimCode(makeScript({ grants: ['GM_getValue'] }));
    // GM_* and the promise namespace exist as closure bindings the wrapper's
    // user code can read, but they are never assigned to window.
    expect(shim).toContain('const GM_getValue =');
    expect(shim).toContain('const GM_setValue =');
    expect(shim).toContain('const GM = {');
    expect(shim).not.toContain('__cmpUsExpose');
    expect(shim).not.toContain('window.GM_getValue');
    expect(shim).not.toContain('window.GM =');
  });
});

describe('per-execution shim instance', () => {
  it('carries its instance id on the private-port auth handshake and event routing', () => {
    const shim = buildGmShimCode(makeScript({ grants: ['GM_getValue'] }));
    expect(shim).toContain('__cmpUsInstanceId');
    expect(shim).toContain('instanceId: INSTANCE_ID');
    expect(shim).toContain('data.instanceId && data.instanceId !== INSTANCE_ID');
    expect(shim).toContain("sendFrame({ t: 'ack'");
    // Both the event and command paths are scoped by scriptId.
    expect(shim).toContain('if (data.scriptId !== SCRIPT_ID) return;');
  });
});
