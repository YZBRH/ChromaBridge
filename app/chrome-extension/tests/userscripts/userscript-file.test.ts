// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  parseUserScriptFile,
  serializeUserScriptFile,
  userScriptFileName,
  userScriptFromParsedFile,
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

// A realistic Tampermonkey header covering the metadata users actually ship.
const TAMPERMONKEY_SOURCE = String.raw`// ==UserScript==
// @name         HN Enhancer
// @namespace    https://example.com/hn
// @version      1.2.3
// @description  Quality-of-life tweaks for the front page
// @match        https://news.ycombinator.com/*
// @match        https://*.example.com/foo/*
// @include      /https:\/\/example\.com\/items\?id=\d+/
// @exclude      https://example.com/private/*
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      api.example.com
// @noframes
// ==/UserScript==

(function () { window.__hn = 1; })();
`;

describe('parseUserScriptFile', () => {
  it('parses a realistic Tampermonkey header into metadata and code', () => {
    const parsed = parseUserScriptFile(TAMPERMONKEY_SOURCE);

    expect(parsed.meta.name).toBe('HN Enhancer');
    expect(parsed.meta.namespace).toBe('https://example.com/hn');
    expect(parsed.meta.version).toBe('1.2.3');
    expect(parsed.meta.description).toBe('Quality-of-life tweaks for the front page');
    expect(parsed.meta.matches).toEqual([
      'https://news.ycombinator.com/*',
      'https://*.example.com/foo/*',
    ]);
    expect(parsed.meta.includes).toEqual([String.raw`/https:\/\/example\.com\/items\?id=\d+/`]);
    expect(parsed.meta.excludes).toEqual(['https://example.com/private/*']);
    expect(parsed.meta.runAt).toBe('document_start');
    expect(parsed.meta.grants).toEqual(['GM_getValue', 'GM_xmlhttpRequest']);
    expect(parsed.meta.connects).toEqual(['api.example.com']);
    expect(parsed.meta.allFrames).toBe(false);
    expect(parsed.meta.manual).toBe(false);
    // Every metadata line here is supported, so nothing is flagged.
    expect(parsed.warnings).toEqual([]);

    // The code is whatever follows the metadata block, and never the header.
    expect(parsed.code).not.toContain('==UserScript==');
    expect(parsed.code).toContain('window.__hn = 1');
  });

  it('maps <all_urls> to the wildcard match pattern', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name All Urls
// @match <all_urls>
// ==/UserScript==
run();`);

    expect(parsed.meta.matches).toEqual(['*://*/*']);
  });

  it('parses @require and @resource without warnings and keeps @updateURL warned', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name Needs Deps
// @match *://*/*
// @require https://cdn.example.com/lib.js
// @resource icon https://example.com/i.png
// @updateURL https://example.com/meta.user.js
// @grant GM_getValue
// ==/UserScript==
run();`);

    expect(parsed.meta.requires).toEqual(['https://cdn.example.com/lib.js']);
    expect(parsed.meta.resources).toEqual([{ name: 'icon', url: 'https://example.com/i.png' }]);
    expect(parsed.warnings.some((w) => /updateurl/i.test(w))).toBe(true);
    // Supported metadata must not be reported.
    expect(parsed.warnings.some((w) => w.includes('@require'))).toBe(false);
    expect(parsed.warnings.some((w) => w.includes('@resource'))).toBe(false);
    expect(parsed.warnings.some((w) => w.includes('GM_getValue'))).toBe(false);
  });

  it('round-trips @require and @resource through export', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name Deps Roundtrip
// @match *://*/*
// @require https://cdn.example.com/lib.js
// @resource icon https://example.com/i.png
// ==/UserScript==
run();`);
    const script = userScriptFromParsedFile(parsed, { id: 'deps', order: 1 });
    expect(script.requires).toEqual(['https://cdn.example.com/lib.js']);
    expect(script.resources).toEqual([{ name: 'icon', url: 'https://example.com/i.png' }]);
    const exported = serializeUserScriptFile(script);
    expect(exported).toMatch(/\/\/ @require\s+https:\/\/cdn\.example\.com\/lib\.js/);
    expect(exported).toMatch(/\/\/ @resource\s+icon https:\/\/example\.com\/i\.png/);
  });

  it('parses @exclude-match and @icon without warnings', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name Exclude Match
// @match *://*/*
// @exclude-match https://private.test/*
// @icon https://example.com/icon.png
// ==/UserScript==
run();`);

    expect(parsed.meta.excludeMatches).toEqual(['https://private.test/*']);
    expect(parsed.meta.icon).toBe('https://example.com/icon.png');
    expect(parsed.warnings).toEqual([]);

    const script = userScriptFromParsedFile(parsed, { id: 'em' });
    expect(script.excludeMatches).toEqual(['https://private.test/*']);
    expect(script.icon).toBe('https://example.com/icon.png');
    const exported = serializeUserScriptFile(script);
    expect(exported).toMatch(/\/\/ @exclude-match\s+https:\/\/private\.test\/\*/);
    expect(exported).toMatch(/\/\/ @icon\s+https:\/\/example\.com\/icon\.png/);
  });

  it('accepts modern GM.* grants and the batch storage APIs', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name Modern Grants
// @match *://*/*
// @grant GM.getValue
// @grant GM.setValue
// @grant GM_getValues
// @grant GM_setValues
// @grant GM_deleteValues
// ==/UserScript==
run();`);

    expect(parsed.meta.grants).toEqual([
      'GM.getValue',
      'GM.setValue',
      'GM_getValues',
      'GM_setValues',
      'GM_deleteValues',
    ]);
    expect(parsed.warnings).toEqual([]);
  });

  it('treats a script without a metadata block as manual code', () => {
    const text = 'window.__noheader = true;';
    const parsed = parseUserScriptFile(text);

    expect(parsed.meta.manual).toBe(true);
    expect(parsed.warnings.length).toBeGreaterThanOrEqual(1);
    // The whole text is kept as code.
    expect(parsed.code).toBe(text);
    expect(parsed.meta.name).toBe('(未命名脚本)');
  });

  it('does not throw on an invalid regex @include and keeps the raw rule', () => {
    const rule = '/[/';
    expect(() =>
      parseUserScriptFile(String.raw`// ==UserScript==
// @name Bad Include
// @include /[/
// @match *://*/*
// ==/UserScript==
run();`),
    ).not.toThrow();

    const parsed = parseUserScriptFile(
      `// ==UserScript==\n// @name Bad Include\n// @include ${rule}\n// @match *://*/*\n// ==/UserScript==\nrun();`,
    );
    expect(parsed.meta.includes).toContain(rule);
  });
});

describe('userScriptFromParsedFile', () => {
  it('builds a disabled, imported script preserving match rules and metadata', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name Imported Script
// @namespace example-ns
// @version 0.0.1
// @match https://a.test/*
// @match https://b.test/*
// @include /\/api\//
// @exclude https://b.test/private/*
// @grant GM_getValue
// @connect api.a.test
// ==/UserScript==
doIt();`);

    const script = userScriptFromParsedFile(parsed, { id: 'imp-1' });

    expect(script.id).toBe('imp-1');
    expect(script.enabled).toBe(false);
    expect(script.source).toBe('imported');
    expect(script.matchType).toBe('pattern');
    expect(script.matchValue).toBe('https://a.test/*\nhttps://b.test/*');
    expect(script.includes).toEqual([String.raw`/\/api\//`]);
    expect(script.excludes).toEqual(['https://b.test/private/*']);
    expect(script.grants).toEqual(['GM_getValue']);
    expect(script.connects).toEqual(['api.a.test']);
    // No @noframes => Tampermonkey's all-frames default.
    expect(script.allFrames).toBe(true);
    expect(script.order).toBe(100);
  });

  it('marks a script with no match/include rules as manual', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name No Rules
// ==/UserScript==
run();`);
    const script = userScriptFromParsedFile(parsed, { id: 'imp-2' });
    expect(script.matchType).toBe('manual');
    expect(script.matchValue).toBe('');
  });
});

describe('serializeUserScriptFile', () => {
  it('roundtrips metadata and code through parse(serialize(script))', () => {
    const original = makeScript({
      id: 'rt',
      name: 'Round Trip',
      order: 42,
      runAt: 'document_end',
      matchType: 'pattern',
      matchValue: 'https://example.com/*\nhttps://*.example.org/docs/*',
      code: 'window.__rt = 1;',
      namespace: 'https://example.com/ns',
      version: '2.0.1',
      description: 'roundtrip demo',
      includes: ['*://*.example.net/*', String.raw`/^https:\/\/regex\.test\//i`],
      excludes: ['https://example.com/private/*'],
      grants: ['GM_getValue', 'GM_setValue'],
      connects: ['api.example.com', '*'],
      allFrames: false,
    });

    const text = serializeUserScriptFile(original);
    expect(text).toContain('run-at');
    expect(text).toContain('document-end');
    expect(text).toContain('@noframes');

    const parsed = parseUserScriptFile(text);
    expect(parsed.meta.name).toBe(original.name);
    expect(parsed.meta.namespace).toBe(original.namespace);
    expect(parsed.meta.version).toBe(original.version);
    expect(parsed.meta.matches).toEqual(['https://example.com/*', 'https://*.example.org/docs/*']);
    expect(parsed.meta.includes).toEqual(original.includes);
    expect(parsed.meta.excludes).toEqual(original.excludes);
    expect(parsed.meta.grants).toEqual(original.grants);
    expect(parsed.meta.connects).toEqual(original.connects);
    expect(parsed.meta.runAt).toBe('document_end');
    expect(parsed.meta.allFrames).toBe(false);
    expect(parsed.code).toBe(original.code);
  });

  it('serializes a manual script without @match and with the manual marker', () => {
    const manual = makeScript({
      id: 'm',
      name: 'Manual One',
      enabled: false,
      matchType: 'manual',
      matchValue: '',
      code: 'window.__m = 1;',
    });

    const text = serializeUserScriptFile(manual);
    expect(text).toContain('@chrome-mcp-plus-manual');
    expect(text).not.toContain('@match');
    // No grants => explicit @grant none.
    expect(text).toMatch(/@grant\s+none/);

    const parsed = parseUserScriptFile(text);
    expect(parsed.meta.manual).toBe(true);
    expect(parsed.code).toBe('window.__m = 1;');
  });

  it('emits @grant none when a script has no grants', () => {
    const text = serializeUserScriptFile(
      makeScript({ matchType: 'pattern', matchValue: 'https://a.test/*' }),
    );
    expect(text).toMatch(/@grant\s+none/);
  });

  it('emits @noframes only when allFrames is not true', () => {
    expect(serializeUserScriptFile(makeScript({ allFrames: false }))).toContain('@noframes');
    // Undefined is treated the same as false: no all-frames opt-in.
    expect(serializeUserScriptFile(makeScript({ allFrames: undefined }))).toContain('@noframes');
    expect(serializeUserScriptFile(makeScript({ allFrames: true }))).not.toContain('@noframes');
  });
});

describe('userScriptFileName', () => {
  it('strips illegal filename characters and ends with .user.js', () => {
    const name = userScriptFileName(makeScript({ name: 'My: Script/Bad*Name?<>|' }));
    expect(name.endsWith('.user.js')).toBe(true);
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });

  it('falls back to the id when the name is empty', () => {
    const name = userScriptFileName(makeScript({ id: 'fallback-id', name: '' }));
    expect(name).toBe('fallback-id v1.0.0.user.js');
  });
});

describe('GM grant coverage', () => {
  const header = String.raw`// ==UserScript==
// @name         Grant coverage
// @namespace    https://example.com/grants
// @version      1.0.0
// @match        https://example.com/*
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_download
// @grant        window.close
// ==/UserScript==
window.__grants = true;
`;

  it('accepts the implemented GM APIs without warnings', () => {
    const parsed = parseUserScriptFile(header);
    expect(parsed.meta.grants).toEqual([
      'GM_addValueChangeListener',
      'GM_removeValueChangeListener',
      'GM_download',
      'window.close',
    ]);
    expect(parsed.warnings.filter((w) => /暂时未实现|暂未实现|不是 GM_\*/.test(w))).toEqual([]);
  });
});

describe('localised metadata', () => {
  it('keeps the base name and ignores non-matching locale suffixes', () => {
    const parsed = parseUserScriptFile(String.raw`// ==UserScript==
// @name         Base Name
// @name:zh-CN    中文名称
// @description  Base description
// @description:zh-CN 中文描述
// @match        https://example.com/*
// ==/UserScript==
run();`);
    // Node has no zh-CN navigator locale, so the base strings survive.
    expect(parsed.meta.name).toBe('Base Name');
    expect(parsed.meta.description).toBe('Base description');
    expect(parsed.warnings).toEqual([]);
  });
});

describe('serialize round-trip edge cases', () => {
  it('escapes glob metacharacters in a contains rule', () => {
    const script = makeScript({
      matchType: 'contains',
      matchValue: 'a*b?c[d]',
      code: 'window.__x = 1;',
    });
    const exported = serializeUserScriptFile(script);
    // A glob include would treat * ? as wildcards. The literal must be emitted
    // as a regex include instead.
    expect(exported).toContain('/a\\*b\\?c\\[d\\]/i');
    expect(exported).not.toMatch(/@include\s+\*a\*b\?c\[d\]\*/);

    const parsed = parseUserScriptFile(exported);
    const reimported = userScriptFromParsedFile(parsed, { id: 'roundtrip' });
    const include = (reimported.includes ?? [])[0];
    expect(include).toBeTruthy();
    const re = new RegExp(include.slice(1, include.lastIndexOf('/')), 'i');
    expect(re.test('https://x.test/?q=a*b?c[d]')).toBe(true);
    expect(re.test('https://x.test/?q=aXXbYcZ')).toBe(false);
  });

  it('keeps the manual marker even when include rules exist', () => {
    const script = makeScript({
      matchType: 'manual',
      matchValue: '',
      includes: ['https://example.com/*'],
      code: 'window.__manual = 1;',
    });
    const exported = serializeUserScriptFile(script);
    expect(exported).toContain('@chrome-mcp-plus-manual');
    expect(exported).toContain('@include');

    const parsed = parseUserScriptFile(exported);
    expect(parsed.meta.manual).toBe(true);
    const reimported = userScriptFromParsedFile(parsed, { id: 'manual' });
    expect(reimported.matchType).toBe('manual');
    expect(reimported.includes).toEqual(['https://example.com/*']);
  });

  it('does not invent an identity namespace', () => {
    const exported = serializeUserScriptFile(makeScript({ namespace: undefined }));
    expect(exported).not.toContain('@namespace');
    expect(serializeUserScriptFile(makeScript({ namespace: 'real-ns' }))).toContain(
      '@namespace    real-ns',
    );
  });
});
