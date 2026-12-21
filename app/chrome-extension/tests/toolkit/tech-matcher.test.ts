// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildDomSelectorIndex,
  collectDomRoots,
  collectJsPaths,
  compilePattern,
  detectTechnologies,
  detectTechnologiesAsync,
  isSafeJsPath,
  MAX_SHADOW_ROOTS,
  normalizeJsPath,
  readJsPath,
  selectorCouldMatch,
  type DomMatchCache,
  type TechDb,
  type TechEvidence,
} from '@/common/toolkit/tech-matcher';

const db: TechDb = {
  technologies: {
    'Test Server': {
      headers: { server: 'TestServer(?:/([\\d.]+))?\\;version:\\1' },
      cats: [22],
      website: 'https://server.test',
    },
    React: {
      js: { React: '^function|object' },
      cats: [59],
    },
    WordPress: {
      meta: { generator: 'WordPress(?: ([\\d.]+))?\\;version:\\1' },
      implies: ['PHP'],
      cats: [1],
    },
    PHP: { cats: [27] },
    'DOM Widget': { dom: { '#widget': { exists: '' } }, cats: [59] },
    Hidden: { html: 'hidden', hidden: true },
    Tracker: { xhr: ['tracker\\.test/collect'], cats: [10] },
    Strong: { js: { StrongGlobal: '' }, excludes: ['Weak'], cats: [59] },
    Weak: { js: { WeakGlobal: '\\;confidence:0' }, excludes: ['Strong'], cats: [59] },
    Layered: { html: ['example\\;confidence:20', 'strong\\;confidence:90'], cats: [59] },

    // Implied attributes: default confidence is 100; explicit attribute wins.
    'Hyva Themes': {
      headers: { 'x-built-with': '^Hyva Themes$' },
      implies: ['Magento\\;version:2'],
      cats: [108],
    },
    Magento: { cookies: { 'X-Magento-Vary': '' }, cats: [6] },
    Apollo: { js: { ApolloClient: '' }, implies: ['TypeScript\\;confidence:50'], cats: [59] },
    TypeScript: { cats: [27] },
    // An implied technology must participate in excludes after the closure.
    Implier: { js: { ImplierGlobal: '' }, implies: ['Implied Excluder'], cats: [59] },
    'Implied Excluder': { excludes: ['Excluded Victim'], cats: [59] },
    'Excluded Victim': { js: { VictimGlobal: '' }, cats: [59] },

    // Symmetric excludes with equal confidence.
    Angular: {
      js: { getAllAngularRootElements: '' },
      excludes: ['AngularJS'],
      cats: [12],
    },
    AngularJS: { js: { angular: '' }, excludes: ['Angular'], cats: [12] },
    Lodash: { js: { '_.differenceBy': '' }, excludes: ['Underscore.js'], cats: [59] },
    'Underscore.js': { js: { '_.restArguments': '' }, excludes: ['Lodash'], cats: [59] },

    // Requires chain: Animation Addons -> Elementor -> WordPress.
    'Animation Addons': {
      scriptSrc: ['animation-addons\\.js'],
      requires: ['WordPress', 'Elementor'],
      cats: [87],
    },
    Elementor: { scriptSrc: ['elementor\\.js'], requires: ['WordPress'], cats: [51] },
    'Category Consumer': {
      js: { CategoryConsumerGlobal: '' },
      requiresCategory: 51,
      cats: [59],
    },
    // Leaf -> Middle -> Root, intentionally ordered so a single pass would keep
    // the leaf while the middle entry disappears.
    'Chain Leaf': { js: { ChainLeafGlobal: '' }, requires: ['Chain Middle'], cats: [59] },
    'Chain Middle': { js: { ChainMiddleGlobal: '' }, requires: ['Chain Root'], cats: [59] },
    'Chain Root': { js: { ChainRootGlobal: '' }, cats: [59] },

    // Cookie name rules.
    Express: { cookies: { 'connect\\.sid': '' }, cats: [18] },
    Drupal: { cookies: { 'SESS[a-f0-9]{32}': '' }, cats: [1] },
    WebSphere: { cookies: { '(?i)ltpatoken': '' }, cats: [22] },
    'NextAuth Cookie': { cookies: { '__Host-next-auth.csrf-token': '' }, cats: [59] },
    'Google Analytics Cookie': { cookies: { '_ga_*': '\\;version:GA4' }, cats: [10] },

    // JS path normalization / safety.
    'Next Page Router': { js: { '.__NEXT_DATA__.gsp': '' }, cats: [12] },
    'Segmented Global': { js: { 'custom-global.some:value': '' }, cats: [59] },
    Unsafe: { js: { '__proto__.polluted': '', 'thing.prototype.mutate': '' }, cats: [59] },

    // DOM descriptors.
    'Style Widget': {
      dom: { '#styled': { attributes: { style: 'color: red' } } },
      cats: [59],
    },
    'Props Widget': {
      dom: { '#styled': { properties: { className: 'styled' } } },
      cats: [59],
    },
    'Exists Version': {
      dom: { 'script[type="text/x-magento-init"]': { exists: '\\;version:2' } },
      cats: [6],
    },

    // Bootstrap banner uses escaped wildcards (`\*!`), which must stay literal.
    Bootstrap: {
      html: ['<style>\\s+/\\*!\\s+\\* Bootstrap v(\\d\\.\\d\\.\\d)\\;version:\\1'],
      cats: [66],
    },

    // Expanded evidence: CSSOM, same-origin probes, robots and resources.
    'CSS Tech': { css: ['--brand-token'], cats: [66] },
    'Probe Tech': {
      probe: { '/probe.txt': 'probe-ok(?:/([\\d.]+))?\\;version:\\1' },
      cats: [1],
    },
    'Probe Existence': { probe: { '/exists.txt': '' }, cats: [1] },
    'Robots Tech': { robots: ['Disallow: /secret'], cats: [1] },
    'Resource Tech': { resource: ['chunk\\.resource\\.js'], cats: [59] },
    'Shadow Widget': {
      dom: { '#shadow-widget': { attributes: { 'data-kind': 'shadow' } } },
      cats: [59],
    },
    'Shadow Host': { dom: { '#shadow-host': { exists: '' } }, cats: [59] },
  },
  categories: {
    '22': { name: 'Web servers' },
    '59': { name: 'JavaScript frameworks' },
    '1': { name: 'CMS' },
    '27': { name: 'Programming languages' },
    '10': { name: 'Analytics' },
    '108': { name: 'Ecommerce' },
    '6': { name: 'Ecommerce' },
    '12': { name: 'JavaScript frameworks' },
    '18': { name: 'Web frameworks' },
    '51': { name: 'Page builders' },
    '87': { name: 'WordPress plugins' },
    '66': { name: 'CSS frameworks' },
  },
};

function evidence(overrides: Partial<TechEvidence> = {}): TechEvidence {
  return {
    url: 'https://example.test/',
    html: '<html><body><div id="widget"></div></body></html>',
    meta: {},
    scriptSrcs: [],
    inlineScripts: [],
    text: '',
    cookies: {},
    headers: {},
    js: {},
    xhr: [],
    ...overrides,
  };
}

function names(overrides: Partial<TechEvidence> = {}): string[] {
  return detectTechnologies(db, evidence(overrides)).map((item) => item.name);
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('technology matcher', () => {
  it('detects headers with versions', () => {
    const detections = detectTechnologies(
      db,
      evidence({ headers: { server: 'TestServer/1.2.3' } }),
    );
    const server = detections.find((item) => item.name === 'Test Server');
    expect(server?.version).toBe('1.2.3');
    expect(server?.categories).toContain('Web servers');
  });

  it('detects meta + implies', () => {
    const detections = detectTechnologies(db, evidence({ meta: { generator: 'WordPress 6.5' } }));
    expect(detections.map((item) => item.name)).toEqual(
      expect.arrayContaining(['WordPress', 'PHP']),
    );
    const wordpress = detections.find((item) => item.name === 'WordPress');
    expect(wordpress?.version).toBe('6.5');
  });

  it('detects JS globals and DOM selectors, skipping hidden entries', () => {
    document.body.innerHTML = '<div id="widget"></div>';
    const detections = detectTechnologies(
      db,
      evidence({ js: { React: 'function' }, html: 'hidden' }),
    );
    const detected = detections.map((item) => item.name);
    expect(detected).toContain('React');
    expect(detected).toContain('DOM Widget');
    expect(detected).not.toContain('Hidden');
  });

  it('detects resource/XHR URLs', () => {
    const detections = detectTechnologies(
      db,
      evidence({ xhr: ['https://tracker.test/collect?event=x'] }),
    );
    expect(detections.map((item) => item.name)).toContain('Tracker');
  });

  it('keeps a strong detection when a weak confidence:0 signal excludes it', () => {
    const detections = detectTechnologies(
      db,
      evidence({ js: { StrongGlobal: '[object]', WeakGlobal: '[object]' } }),
    );
    const detected = detections.map((item) => item.name);
    expect(detected).toContain('Strong');
    expect(detected).not.toContain('Weak');
  });

  it('uses the highest-confidence pattern, not the first match', () => {
    const detections = detectTechnologies(
      db,
      evidence({ html: '<html><body><strong>example</strong></body></html>' }),
    );
    expect(detections.find((item) => item.name === 'Layered')?.confidence).toBe(90);
  });

  it('collects JS paths from the database', () => {
    expect(collectJsPaths(db)).toEqual(
      expect.arrayContaining(['React', 'StrongGlobal', 'WeakGlobal']),
    );
  });
});

describe('pattern compilation', () => {
  it('does not double-escape slashes in URL patterns', () => {
    const regex = compilePattern('https?:\\/\\/.+\\.web\\.ahdev\\.cloud');
    expect(regex).not.toBeNull();
    expect(regex?.test('https://abc.web.ahdev.cloud/app.js')).toBe(true);
  });

  it('keeps escaped wildcards literal so the Bootstrap banner matches', () => {
    document.body.innerHTML = '';
    const detections = detectTechnologies(
      db,
      evidence({
        html: '<style>\n/*! * Bootstrap v5.3.0  | MIT License */</style>',
        meta: {},
      }),
    );
    const bootstrap = detections.find((item) => item.name === 'Bootstrap');
    expect(bootstrap?.version).toBe('5.3.0');
  });

  it('does not rewrite quantifiers inside character classes', () => {
    // `[^"+]` means "neither a quote nor a plus"; rewriteWildcards used to
    // turn the `+` member into `{1,250}`, which incorrectly allowed a plus.
    const notQuotePlus = compilePattern('^[^"+]$');
    expect(notQuotePlus?.test("'")).toBe(true);
    expect(notQuotePlus?.test('a')).toBe(true);
    expect(notQuotePlus?.test('+')).toBe(false);
    expect(notQuotePlus?.test('"')).toBe(false);

    const wordPlusHyphen = compilePattern('^[\\w+\\-]+$');
    expect(wordPlusHyphen?.test('a+b-c')).toBe(true);
    expect(wordPlusHyphen?.test('a{b')).toBe(false);
  });

  it('leaves escaped plus and star literals intact', () => {
    expect(compilePattern('a\\+b')?.test('a+b')).toBe(true);
    expect(compilePattern('a\\+b')?.test('aaab')).toBe(false);
    expect(compilePattern('a\\*b')?.test('a*b')).toBe(true);
    expect(compilePattern('a\\*b')?.test('ab')).toBe(false);
  });
});

describe('implies attributes', () => {
  it('applies implied version with the default confidence', () => {
    const detections = detectTechnologies(
      db,
      evidence({ headers: { 'x-built-with': 'Hyva Themes' } }),
    );
    const magento = detections.find((item) => item.name === 'Magento');
    expect(magento?.version).toBe('2');
    expect(magento?.confidence).toBe(100);
  });

  it('applies a declared implied confidence', () => {
    const detections = detectTechnologies(db, evidence({ js: { ApolloClient: '[object]' } }));
    const typescript = detections.find((item) => item.name === 'TypeScript');
    expect(typescript?.confidence).toBe(50);
  });
});

describe('excludes', () => {
  it('keeps one side of an equal-confidence Angular/AngularJS exclusion', () => {
    const detected = names({
      js: { getAllAngularRootElements: 'function', angular: '[object]' },
    });
    // Dataset order is the deterministic tie-break: Angular precedes AngularJS.
    expect(detected.filter((name) => name === 'Angular' || name === 'AngularJS')).toEqual([
      'Angular',
    ]);
  });

  it('keeps one side of an equal-confidence Lodash/Underscore exclusion', () => {
    const detected = names({
      js: { '_.differenceBy': 'function', '_.restArguments': 'function' },
    });
    expect(detected.filter((name) => name === 'Lodash' || name === 'Underscore.js')).toEqual([
      'Lodash',
    ]);
  });

  it('runs excludes again after implications add a technology', () => {
    const detected = names({ js: { ImplierGlobal: '[object]', VictimGlobal: '[object]' } });
    expect(detected).toContain('Implied Excluder');
    expect(detected).not.toContain('Excluded Victim');
  });
});

describe('requires', () => {
  it('prunes a requires chain iteratively when the root is absent', () => {
    const detected = names({
      scriptSrcs: ['https://cdn.test/animation-addons.js', 'https://cdn.test/elementor.js'],
    });
    // Elementor requires WordPress, which is absent; Animation Addons requires
    // Elementor, so both must disappear on the second pruning pass.
    expect(detected).not.toContain('Animation Addons');
    expect(detected).not.toContain('Elementor');
  });

  it('keeps a fully satisfied requires chain', () => {
    document.body.innerHTML = '<div id="widget"></div>';
    const detected = names({
      meta: { generator: 'WordPress 6.5' },
      scriptSrcs: ['https://cdn.test/animation-addons.js', 'https://cdn.test/elementor.js'],
    });
    expect(detected).toEqual(
      expect.arrayContaining(['WordPress', 'Elementor', 'Animation Addons']),
    );
  });

  it('prunes a three-level requires chain until it reaches a fixed point', () => {
    // Chain Leaf is processed before Chain Middle, so a single pass sees the
    // middle entry as present and would wrongly keep the leaf.
    const detected = names({
      js: { ChainLeafGlobal: 'function', ChainMiddleGlobal: 'function' },
    });
    expect(detected).not.toContain('Chain Leaf');
    expect(detected).not.toContain('Chain Middle');
  });

  it('prunes requiresCategory when the category provider is pruned first', () => {
    // Elementor supplies category 51 but requires WordPress. Without
    // WordPress, Elementor is pruned, and the category consumer must follow on
    // a later pass instead of satisfying itself from a stale detection.
    const withoutWordPress = names({
      js: { CategoryConsumerGlobal: '[object]' },
      scriptSrcs: ['https://cdn.test/elementor.js'],
    });
    expect(withoutWordPress).not.toContain('Elementor');
    expect(withoutWordPress).not.toContain('Category Consumer');

    const withWordPress = names({
      js: { CategoryConsumerGlobal: '[object]' },
      meta: { generator: 'WordPress 6.5' },
      scriptSrcs: ['https://cdn.test/elementor.js'],
    });
    expect(withWordPress).toEqual(
      expect.arrayContaining(['WordPress', 'Elementor', 'Category Consumer']),
    );
  });
});

describe('cookies', () => {
  it('matches regex cookie names and values', () => {
    expect(names({ cookies: { 'connect.sid': 's%3Aabc' } })).toContain('Express');

    const drupalSession = `sess${'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6'}`;
    expect(names({ cookies: { [drupalSession]: 'value' } })).toContain('Drupal');

    expect(names({ cookies: { ltpatoken: 'value' } })).toContain('WebSphere');
  });

  it('keeps exact dotted cookie names', () => {
    expect(names({ cookies: { '__host-next-auth.csrf-token': 'csrf' } })).toContain(
      'NextAuth Cookie',
    );
    expect(
      names({ cookiePairs: [{ name: '__Host-next-auth.csrf-token', value: 'csrf' }] }),
    ).toContain('NextAuth Cookie');
    // Existence rules must also match cookies with an empty value.
    expect(names({ cookies: { '__host-next-auth.csrf-token': '' } })).toContain('NextAuth Cookie');
  });

  it('matches glob cookie names and carries the value version attribute', () => {
    const detections = detectTechnologies(db, evidence({ cookies: { _ga_ABC123: 'G-12345' } }));
    const analytics = detections.find((item) => item.name === 'Google Analytics Cookie');
    expect(analytics?.version).toBe('GA4');
  });

  it('matches case-sensitive raw cookie pairs', () => {
    expect(names({ cookiePairs: [{ name: 'LTPAToken', value: 'value' }] })).toContain('WebSphere');
    // Raw pairs are also accepted directly in `cookies`.
    expect(names({ cookies: [{ name: 'LTPAToken', value: 'value' }] })).toContain('WebSphere');
  });
});

describe('DOM descriptors', () => {
  it('reads attribute descriptors through getAttribute, not DOM properties', () => {
    document.body.innerHTML = '<div id="styled" style="color: red" class="styled"></div>';
    const detected = names();
    expect(detected).toContain('Style Widget');
    expect(detected).toContain('Props Widget');
  });

  it('supports exists descriptors that only carry a version attribute', () => {
    document.body.innerHTML = '<script type="text/x-magento-init"></script>';
    const detections = detectTechnologies(db, evidence());
    const exists = detections.find((item) => item.name === 'Exists Version');
    expect(exists?.version).toBe('2');
  });
});

describe('CSS, probe, robots and resource evidence', () => {
  it('matches declarations and selectors collected from CSSOM', () => {
    expect(names({ css: [':root{--brand-token: 1px}'] })).toContain('CSS Tech');
    expect(names({ css: ['.unrelated{color:red}'] })).not.toContain('CSS Tech');
  });

  it('matches same-origin probe response text and extracts versions', () => {
    const detections = detectTechnologies(
      db,
      evidence({ probe: { '/probe.txt': 'probe-ok/2.4.1' } }),
    );
    const probe = detections.find((item) => item.name === 'Probe Tech');
    expect(probe?.version).toBe('2.4.1');
  });

  it('treats an empty probe pattern as existence and ignores unfetched probes', () => {
    expect(names({ probe: { '/exists.txt': '' } })).toContain('Probe Existence');
    // A path that is not in the evidence map must not match, even with an
    // empty pattern: failures and absent fetches are not existence evidence.
    expect(names({ probe: { '/other.txt': '' } })).not.toContain('Probe Existence');
  });

  it('matches robots.txt rules', () => {
    expect(names({ robots: ['User-agent: *\nDisallow: /secret\n'] })).toContain('Robots Tech');
    expect(names({ robots: ['User-agent: *\nAllow: /\n'] })).not.toContain('Robots Tech');
  });

  it('matches generic resource timing URLs', () => {
    expect(names({ resource: ['https://cdn.test/chunk.resource.js'] })).toContain('Resource Tech');
  });
});

describe('shadow DOM traversal', () => {
  it('finds selectors and attributes inside open shadow roots', () => {
    const host = document.createElement('div');
    host.id = 'shadow-host';
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const widget = document.createElement('span');
    widget.id = 'shadow-widget';
    widget.setAttribute('data-kind', 'shadow');
    shadow.appendChild(widget);

    const detected = names();
    expect(detected).toContain('Shadow Host');
    expect(detected).toContain('Shadow Widget');
  });

  it('does not enter closed shadow roots', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'closed' });
    const widget = document.createElement('span');
    widget.id = 'shadow-widget';
    widget.setAttribute('data-kind', 'shadow');
    shadow.appendChild(widget);

    expect(names()).not.toContain('Shadow Widget');
  });

  it('caps discovered open shadow roots', () => {
    for (let index = 0; index < MAX_SHADOW_ROOTS + 10; index += 1) {
      const host = document.createElement('div');
      document.body.appendChild(host);
      host.attachShadow({ mode: 'open' });
    }
    const roots = collectDomRoots();
    expect(roots[0]).toBe(document);
    expect(roots.length).toBeLessThanOrEqual(MAX_SHADOW_ROOTS + 1);
  });
});

describe('JS paths', () => {
  it('normalizes leading dots and looks up the normalized evidence key', () => {
    expect(normalizeJsPath('.__NEXT_DATA__.gsp')).toBe('__NEXT_DATA__.gsp');
    expect(names({ js: { '__NEXT_DATA__.gsp': '[object]' } })).toContain('Next Page Router');
    expect(names({ js: { '.__NEXT_DATA__.gsp': '[object]' } })).toContain('Next Page Router');
  });

  it('collects normalized paths and rejects prototype-chain paths', () => {
    const paths = collectJsPaths(db);
    expect(paths).toContain('__NEXT_DATA__.gsp');
    expect(paths).not.toContain('.__NEXT_DATA__.gsp');
    expect(paths).not.toContain('__proto__.polluted');
    expect(paths).not.toContain('thing.prototype.mutate');
    expect(isSafeJsPath('__proto__.polluted')).toBe(false);
    expect(isSafeJsPath('constructor')).toBe(false);
    expect(isSafeJsPath('custom-global.some:value')).toBe(true);
  });

  it('allows arbitrary dot-separated segments with bracket access', () => {
    expect(names({ js: { 'custom-global.some:value': 'yes' } })).toContain('Segmented Global');
    const nested = { a: { 'b-c': [{ 'd e': 42 }] } };
    expect(readJsPath(nested, '.a.b-c.0.d e')).toBe(42);
    expect(readJsPath(nested, 'a.__proto__.x')).toBeUndefined();
  });

  it('does not detect prototype-chain evidence paths', () => {
    const detected = names({
      js: { '__proto__.polluted': 'value', 'thing.prototype.mutate': 'x' },
    });
    expect(detected).not.toContain('Unsafe');
  });
});

describe('DOM selector prefilter', () => {
  it('proves impossible simple selectors while keeping possible ones', () => {
    document.body.innerHTML =
      '<a class="cta" href="https://Example.com/Path">x</a><section><span data-x="1"></span></section>';
    const index = buildDomSelectorIndex([document]);

    expect(selectorCouldMatch("a[href*='nope']", index)).toBe(false);
    expect(selectorCouldMatch('model-viewer', index)).toBe(false);
    expect(selectorCouldMatch('.missing', index)).toBe(false);
    expect(selectorCouldMatch('#missing', index)).toBe(false);
    expect(selectorCouldMatch("a[href*='example.com']", index)).toBe(true);
    expect(selectorCouldMatch('.cta', index)).toBe(true);
    expect(selectorCouldMatch('[data-x]', index)).toBe(true);
    expect(selectorCouldMatch("a[href*='example.com'] > img", index)).toBe(false);
  });

  it('scopes attribute checks to the tag in the same compound', () => {
    document.body.innerHTML = '<section><a href="/needle">x</a></section>';
    const index = buildDomSelectorIndex([document]);
    // The href lives on `a`, not on `section`; checking it against `section`
    // would be a false negative.
    expect(selectorCouldMatch("section > a[href*='needle']", index)).toBe(true);
    expect(selectorCouldMatch("section[href*='needle'] > a", index)).toBe(false);
  });

  it('keeps colons that appear inside attribute values', () => {
    document.body.innerHTML = '<a data-x="a:b" href="http://example.com/x">x</a>';
    const index = buildDomSelectorIndex([document]);
    expect(selectorCouldMatch('[data-x="a:b"]', index)).toBe(true);
    expect(selectorCouldMatch('[href="http://example.com/x"]', index)).toBe(true);
    expect(selectorCouldMatch('[data-x="z:b"]', index)).toBe(false);
    expect(document.querySelector('[data-x="a:b"]')).not.toBeNull();
  });

  it('leaves unsupported pseudo and escaped selectors to the engine', () => {
    document.body.innerHTML = '<div class="keep"></div>';
    const index = buildDomSelectorIndex([document]);
    expect(selectorCouldMatch('div:not(.missing)', index)).toBe(true);
    expect(selectorCouldMatch('div:has(span)', index)).toBe(true);
    expect(selectorCouldMatch('div\\:escaped', index)).toBe(true);
  });

  it('never rejects a selector that really matches', () => {
    document.body.innerHTML =
      '<div class="keep" data-v="1"><a href="/needle">n</a><span>s</span></div>';
    const index = buildDomSelectorIndex([document]);
    const selectors = [
      'a',
      'a[href]',
      "a[href*='needle']",
      "a[href*='missing']",
      '.keep',
      'div.keep',
      'div[data-v="1"]',
      'div > a',
      'div > span',
      'span',
      'model-viewer',
      'div:not(.missing)',
    ];
    for (const selector of selectors) {
      if (!selectorCouldMatch(selector, index)) {
        // Safe rejection: the real engine must agree there is no match.
        expect(document.querySelector(selector)).toBeNull();
      }
    }
  });
});

describe('DOM existence fast path', () => {
  it('uses querySelector for existence-only rules and preserves versions', () => {
    document.body.innerHTML = '<div id="only"></div><div id="late"></div>';
    const forms: TechDb = {
      technologies: {
        'String Form': { dom: '#only', cats: [] },
        'Bool Form': { dom: { '#only': { exists: true } }, cats: [] },
        'False Form': { dom: { '#only': { exists: false } }, cats: [] },
        'Version Form': { dom: { '#late': { exists: '\\;version:7' } }, cats: [] },
      },
      categories: {},
    };
    const querySelectorAll = vi.spyOn(document, 'querySelectorAll');
    const detected = detectTechnologies(forms, evidence()).map((item) => item.name);
    // The inventory is the only node-list query; existence checks use
    // document.querySelector and return at the first hit.
    expect(querySelectorAll.mock.calls.every(([selector]) => selector === '*')).toBe(true);
    querySelectorAll.mockRestore();

    expect(detected).toEqual(expect.arrayContaining(['String Form', 'Bool Form', 'Version Form']));
    expect(detected).not.toContain('False Form');
    expect(
      detectTechnologies(forms, evidence()).find((item) => item.name === 'Version Form')?.version,
    ).toBe('7');
  });

  it('materializes nodes only for text/attribute/property rules', () => {
    document.body.innerHTML = '<div id="styled" style="color: red" class="styled"></div>';
    const querySelectorAll = vi.spyOn(document, 'querySelectorAll');
    detectTechnologies(db, evidence());
    const selectors = querySelectorAll.mock.calls.map(([selector]) => selector);
    querySelectorAll.mockRestore();
    // `#styled` carries attributes and properties, so it is queried as a node
    // list (plus the single inventory traversal).
    expect(selectors.filter((selector) => selector === '#styled').length).toBeGreaterThan(0);
  });
});

describe('DOM result cache', () => {
  const cacheDb: TechDb = {
    technologies: {
      'Cached Widget': { dom: { '#cache-widget': { exists: '' } }, cats: [] },
    },
    categories: {},
  };

  it('reuses cached results until the caller clears the cache', () => {
    document.body.innerHTML = '<div id="cache-widget"></div>';
    const cache: DomMatchCache = new Map();
    expect(detectTechnologies(cacheDb, evidence(), { domCache: cache })).toHaveLength(1);

    document.body.innerHTML = '';
    // Same DOM revision: the cached positive result is reused.
    expect(detectTechnologies(cacheDb, evidence(), { domCache: cache })).toHaveLength(1);

    cache.clear();
    expect(detectTechnologies(cacheDb, evidence(), { domCache: cache })).toHaveLength(0);
  });
});

describe('short-circuit and version capture', () => {
  it('stops after a full-confidence version but still fills a missing version', () => {
    document.body.innerHTML = '<div id="late"></div>';
    const shortCircuitDb: TechDb = {
      technologies: {
        'Early Version': {
          html: ['early-\\;version:1.0'],
          dom: { '#late': { exists: '\\;version:9' } },
          cats: [],
        },
        'Late Version': {
          html: ['late-'],
          dom: { '#late': { exists: '\\;version:9' } },
          cats: [],
        },
      },
      categories: {},
    };
    const detections = detectTechnologies(shortCircuitDb, evidence({ html: 'early- late-' }));
    expect(detections.find((item) => item.name === 'Early Version')?.version).toBe('1.0');
    expect(detections.find((item) => item.name === 'Late Version')?.version).toBe('9');
    expect(detections.every((item) => item.confidence === 100)).toBe(true);
  });
});

describe('async detection', () => {
  it('matches the synchronous result and yields between batches', async () => {
    document.body.innerHTML = '<div id="widget"></div>';
    const input = evidence({ js: { React: 'function' }, html: '<div id="widget"></div>' });
    const sync = detectTechnologies(db, input);
    let yields = 0;
    const asyncResult = await detectTechnologiesAsync(db, input, {
      batchSize: 5,
      sliceMs: 1,
      yieldToMain: async () => {
        yields += 1;
      },
    });
    expect(asyncResult).toEqual(sync);
    expect(yields).toBeGreaterThan(0);
  });

  it('keeps results identical when a DOM cache is supplied', async () => {
    document.body.innerHTML = '<div id="widget"></div>';
    const input = evidence({ js: { React: 'function' } });
    const cache: DomMatchCache = new Map();
    const first = await detectTechnologiesAsync(db, input, { domCache: cache });
    const second = await detectTechnologiesAsync(db, input, { domCache: cache });
    expect(second).toEqual(first);
    expect(cache.size).toBeGreaterThan(0);
  });
});
