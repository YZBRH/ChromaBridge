// @vitest-environment jsdom
/**
 * Performance regression guard for the technology scanner.
 *
 * The fixture approximates the reported heavy page (6,604 nodes / ~180KB) and
 * the dataset is the real generated one (7,707 technologies, 1,818 DOM
 * selectors). jsdom is much slower than Chrome, so thresholds are deliberately
 * generous; the meaningful assertions are:
 *  - the DOM phase stays well below the pre-optimization jsdom cost (~3.4s),
 *  - a second scan over an unchanged DOM skips almost all of the DOM phase,
 *  - async detection produces exactly the synchronous result,
 *  - the fixture's detection set (name/version/confidence) does not drift.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildDomSelectorIndex,
  detectTechnologies,
  detectTechnologiesAsync,
  selectorCouldMatch,
  type DomMatchCache,
  type TechDb,
  type TechEvidence,
} from '@/common/toolkit/tech-matcher';

const db = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/toolkit/tech/db.scan.json'), 'utf8'),
) as TechDb;

function buildFixtureHtml(): string {
  const parts: string[] = [];
  for (let i = 0; i < 700; i += 1) {
    parts.push(
      `<section class="card c${i % 10}" data-idx="${i}"><h2>Card ${i}</h2><p>${'lorem ipsum '.repeat(5)}</p><a href="https://example.com/page/${i}">link</a><img src="/img/${i}.png" alt="x"><span class="tag">t</span></section>`,
    );
  }
  for (let i = 0; i < 400; i += 1) parts.push(`<script src="/js/chunk-${i}.js"></script>`);
  for (let i = 0; i < 300; i += 1) parts.push(`<link rel="stylesheet" href="/css/s-${i}.css">`);
  for (let i = 0; i < 300; i += 1) parts.push(`<iframe src="/frame/${i}"></iframe>`);
  for (let i = 0; i < 100; i += 1) parts.push(`<form id="f${i}"><input name="q${i}"></form>`);
  for (let i = 0; i < 100; i += 1) parts.push(`<div class="extra e${i}"></div>`);
  for (let i = 0; i < 50; i += 1) parts.push(`<table><tr><td>${i}</td></tr></table>`);
  for (let i = 0; i < 20; i += 1) parts.push(`<meta name="m${i}" content="v${i}">`);
  for (let i = 0; i < 500; i += 1) parts.push(`<a href="/nav/${i}">n${i}</a>`);
  for (let i = 0; i < 434; i += 1) parts.push(`<span class="x">${i}</span>`);
  return parts.join('');
}

function emptyEvidence(): TechEvidence {
  return {
    url: 'https://example.test/',
    html: '',
    meta: {},
    scriptSrcs: [],
    inlineScripts: [],
    text: '',
    cookies: {},
    headers: {},
    js: {},
    xhr: [],
    css: [],
    resource: [],
  };
}

function fullEvidence(html: string): TechEvidence {
  return {
    url: 'https://example.test/',
    html,
    meta: {},
    scriptSrcs: Array.from(document.scripts)
      .map((script) => script.src)
      .filter(Boolean),
    inlineScripts: [],
    text: document.body.textContent || '',
    cookies: {},
    headers: { server: 'nginx/1.25.3' },
    js: { React: 'object', __NEXT_DATA__: '[object]' },
    xhr: [],
    css: [],
    resource: [],
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function pick(detections: ReturnType<typeof detectTechnologies>) {
  return detections.map((item) => ({
    name: item.name,
    confidence: item.confidence,
    version: item.version ?? '',
  }));
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('technology scan performance', () => {
  it('keeps the DOM phase bounded, caches unchanged DOM and preserves detections', () => {
    document.body.innerHTML = buildFixtureHtml();
    const nodes = document.querySelectorAll('*').length;
    const serialized = document.documentElement.outerHTML;
    expect(nodes).toBeGreaterThan(6_000);
    expect(nodes).toBeLessThan(7_500);
    expect(serialized.length).toBeGreaterThan(150_000);

    const full = fullEvidence(serialized);
    const empty = emptyEvidence();
    // Warm the regex compile cache and V8 feedback.
    detectTechnologies(db, full);
    detectTechnologies(db, empty);

    const domSamples: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const start = performance.now();
      detectTechnologies(db, empty);
      domSamples.push(performance.now() - start);
    }
    const domMs = median(domSamples);

    const totalSamples: number[] = [];
    let detections = detectTechnologies(db, full);
    for (let index = 0; index < 2; index += 1) {
      const start = performance.now();
      detections = detectTechnologies(db, full);
      totalSamples.push(performance.now() - start);
    }
    const totalMs = median(totalSamples);

    // Second scan over the unchanged DOM must skip the selector queries.
    const cache: DomMatchCache = new Map();
    detectTechnologies(db, empty, { domCache: cache });
    const cacheStart = performance.now();
    detectTechnologies(db, empty, { domCache: cache });
    const cachedDomMs = performance.now() - cacheStart;

    // Detection parity on the fixture.
    expect(pick(detections)).toEqual([
      { name: 'Next.js', confidence: 100, version: '' },
      { name: 'Nginx', confidence: 100, version: '1.25.3' },
      { name: 'React', confidence: 100, version: '' },
      { name: 'Webpack', confidence: 100, version: '' },
    ]);

    let yields = 0;
    return detectTechnologiesAsync(db, full, {
      batchSize: 250,
      yieldToMain: async () => {
        yields += 1;
      },
    }).then((asyncResult) => {
      expect(pick(asyncResult)).toEqual(pick(detections));
      expect(yields).toBeGreaterThan(0);

      console.log(
        JSON.stringify({
          nodes,
          htmlBytes: serialized.length,
          domMs: Number(domMs.toFixed(2)),
          cachedDomMs: Number(cachedDomMs.toFixed(2)),
          totalMs: Number(totalMs.toFixed(2)),
          regexMs: Number((totalMs - domMs).toFixed(2)),
          yields,
          detections: detections.length,
        }),
      );

      // Generous CI ceilings; actual jsdom numbers are ~0.3s DOM / ~0.5s total.
      expect(domMs).toBeLessThan(2_000);
      expect(totalMs).toBeLessThan(4_000);
      expect(cachedDomMs).toBeLessThan(Math.max(100, domMs * 0.5));
    });
  }, 60_000);
});

describe('DOM prefilter safety on the real dataset', () => {
  function datasetSelectors(): string[] {
    const selectors = new Set<string>();
    for (const tech of Object.values(db.technologies)) {
      if (!tech.dom) continue;
      const entries =
        typeof tech.dom === 'string'
          ? [tech.dom]
          : Array.isArray(tech.dom)
            ? tech.dom
            : Object.keys(tech.dom);
      for (const selector of entries) selectors.add(selector);
    }
    return Array.from(selectors);
  }

  /** Build a page that deliberately satisfies as many selectors as possible. */
  function buildHostilePage(): void {
    const selectors = datasetSelectors();
    const tags = new Set<string>();
    const classTokens = new Set<string>();
    const idTokens = new Set<string>();
    const attributes: Array<{ tag: string; name: string; value: string | null }> = [];
    const tagPattern = /^([a-zA-Z][\w-]*)/;
    const attributePattern =
      /\[\s*([^\s~|^$*=\]]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+?)))?\s*[is]?\s*\]/g;
    const classPattern = /\.([\w-]+)/g;
    const idPattern = /#([\w-]+)/g;

    for (const selector of selectors) {
      const tag = tagPattern.exec(selector)?.[1]?.toLowerCase();
      if (tag) tags.add(tag);
      for (const match of selector.matchAll(classPattern)) classTokens.add(match[1]);
      for (const match of selector.matchAll(idPattern)) idTokens.add(match[1]);
      for (const match of selector.matchAll(attributePattern)) {
        attributes.push({
          tag: tag || 'div',
          name: match[1].toLowerCase(),
          value: match[3] ?? match[4] ?? match[5] ?? null,
        });
      }
    }

    document.body.innerHTML = '';
    const elements = new Map<string, Element>();
    const ensure = (tag: string): Element => {
      let element = elements.get(tag);
      if (!element) {
        try {
          element = document.createElement(tag);
        } catch {
          element = document.createElement('div');
        }
        elements.set(tag, element);
        document.body.appendChild(element);
      }
      return element;
    };
    for (const tag of tags) ensure(tag);
    const fallback = ensure('div');
    for (const token of classTokens) fallback.classList.add(token);
    for (const token of idTokens) {
      const element = ensure('div');
      element.id = token;
    }
    for (const attribute of attributes) {
      const element = ensure(attribute.tag);
      try {
        element.setAttribute(attribute.name, attribute.value ?? '');
      } catch {
        // Selector attributes such as `xmlns\:w` are not valid DOM names.
      }
    }
  }

  it('never rejects a selector that the real engine can match', () => {
    buildHostilePage();
    const selectors = datasetSelectors();
    const index = buildDomSelectorIndex([document]);
    const falseNegatives: string[] = [];
    let rejected = 0;
    let matched = 0;
    for (const selector of selectors) {
      let matches = false;
      try {
        matches = document.querySelector(selector) !== null;
      } catch {
        continue; // Invalid for the engine; irrelevant either way.
      }
      if (matches) matched += 1;
      if (!selectorCouldMatch(selector, index)) {
        rejected += 1;
        if (matches) falseNegatives.push(selector);
      }
    }
    expect(falseNegatives).toEqual([]);
    // The prefilter must actually be doing work on this page.
    expect(rejected).toBeGreaterThan(200);
    expect(matched).toBeGreaterThan(100);
  });
});
