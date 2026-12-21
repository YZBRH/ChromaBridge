// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const helperSource = readFileSync(
  path.join(testDir, '../../inject-scripts/accessibility-tree-helper.js'),
  'utf8',
);

interface TreeResult {
  pageContent: string;
  totalLines: number;
  shownLines: number;
  offset: number;
  truncated: boolean;
  nextOffset: number | null;
  refMap: Array<{ ref: string; selector: string; rect: any }>;
  stats: {
    processed: number;
    included: number;
    durationMs: number;
    visited?: number;
    excluded?: number;
    stopped?: boolean;
  };
  windowed: boolean;
  stopped?: boolean;
  stopReason?: string | null;
  limits?: { maxNodes?: number; maxVisitedNodes?: number; maxAttrValue?: number };
}

const CSSStub = {
  escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`),
};

const chromeStub = { runtime: { onMessage: { addListener() {} } } };

function loadHelper(): void {
  const w = window as any;
  delete w.__ACCESSIBILITY_TREE_HELPER_INITIALIZED__;
  delete w.__generateAccessibilityTree;
  w.__claudeElementMap = {};
  w.__claudeRefCounter = 0;

  // jsdom has no layout engine: give every element a non-zero box so the
  // helper's visibility checks behave like a real browser.
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() {
      return 10;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() {
      return 10;
    },
  });

  const fn = new Function(
    'window',
    'document',
    'Node',
    'Element',
    'CSS',
    'chrome',
    'performance',
    helperSource,
  ) as (...args: any[]) => void;
  fn(window, document, Node, Element, CSSStub, chromeStub, performance);
}

function render(rows: number): void {
  document.body.innerHTML = `<h1>Title</h1>${Array.from(
    { length: rows },
    (_, i) => `<div class="row" id="r${i}"><span>item ${i}</span><button>b${i}</button></div>`,
  ).join('')}`;
}

function generate(options: Record<string, any> = {}, filter: 'all' | null = 'all'): TreeResult {
  return (window as any).__generateAccessibilityTree(filter, options) as TreeResult;
}

function lines(result: TreeResult): string[] {
  return result.pageContent ? result.pageContent.split('\n') : [];
}

function normalizeRefs(value: string): string {
  return value.replace(/ref=ref_\d+/g, 'ref=#');
}

beforeEach(() => {
  loadHelper();
  render(300); // 602 included lines: body + h1 + 300 spans + 300 buttons
});

describe('accessibility tree helper line window', () => {
  it('builds only the default 300-line window and reports exact totals', () => {
    const result = generate({});

    expect(result.windowed).toBe(true);
    expect(result.totalLines).toBe(602);
    expect(result.shownLines).toBe(300);
    expect(result.offset).toBe(0);
    expect(result.truncated).toBe(true);
    expect(result.nextOffset).toBe(300);
    expect(lines(result)).toHaveLength(300);
    expect(result.stats.included).toBe(602);
    expect(result.stats.processed).toBe(602);
  });

  it('honours an offset and matches the full traversal window', () => {
    const full = generate({ full: true });
    const fullLines = lines(full);
    expect(fullLines).toHaveLength(602);

    loadHelper();
    const offset = generate({ maxLines: 100, offset: 300 });

    expect(offset.totalLines).toBe(602);
    expect(offset.shownLines).toBe(100);
    expect(offset.offset).toBe(300);
    expect(offset.nextOffset).toBe(400);
    expect(offset.truncated).toBe(true);
    const expected = fullLines.slice(300, 400).map(normalizeRefs);
    expect(lines(offset).map(normalizeRefs)).toEqual(expected);
  });

  it('reports an empty window when the offset is past the end', () => {
    const result = generate({ maxLines: 300, offset: 10_000 });

    expect(result.totalLines).toBe(602);
    expect(result.shownLines).toBe(0);
    expect(result.offset).toBe(602);
    expect(result.truncated).toBe(false);
    expect(result.nextOffset).toBeNull();
    expect(result.pageContent).toBe('');
  });

  it('handles the last-line boundary without a next offset', () => {
    const result = generate({ maxLines: 300, offset: 601 });

    expect(result.totalLines).toBe(602);
    expect(result.shownLines).toBe(1);
    expect(result.offset).toBe(601);
    expect(result.truncated).toBe(false);
    expect(result.nextOffset).toBeNull();
  });

  it('clamps maxLines to the remaining lines at the end', () => {
    const result = generate({ maxLines: 50, offset: 560 });

    expect(result.totalLines).toBe(602);
    expect(result.shownLines).toBe(42);
    expect(result.offset).toBe(560);
    expect(result.truncated).toBe(false);
    expect(result.nextOffset).toBeNull();
  });

  it('keeps refs resolvable and reuses them on repeat calls', () => {
    const first = generate({});
    const refs = [...first.pageContent.matchAll(/ref=(ref_\d+)/g)].map((m) => m[1]);
    expect(refs.length).toBe(300);

    const map = (window as any).__claudeElementMap;
    for (const ref of refs) {
      expect(map[ref], ref).toBeTruthy();
      expect(map[ref].deref()).toBeInstanceOf(Element);
    }

    // refMap only contains interactive elements from the returned lines and
    // every selector is usable.
    expect(first.refMap.length).toBeGreaterThan(0);
    expect(first.refMap.length).toBeLessThanOrEqual(300);
    for (const entry of first.refMap) {
      expect(refs).toContain(entry.ref);
      expect(entry.selector.length).toBeGreaterThan(0);
      expect(document.querySelector(entry.selector)).toBeTruthy();
    }

    // A repeat call reuses the same refs for the same elements.
    const second = generate({});
    expect(second.pageContent).toBe(first.pageContent);
  });

  it('full:true retains the complete traversal and ref map', () => {
    const result = generate({ full: true });

    expect(result.totalLines).toBe(602);
    expect(result.shownLines).toBe(602);
    expect(result.offset).toBe(0);
    expect(result.truncated).toBe(false);
    expect(result.nextOffset).toBeNull();
    expect(lines(result)).toHaveLength(602);
    expect(result.refMap.length).toBe(300);
  });

  it('maxLines:0 is equivalent to a full traversal', () => {
    const full = generate({ full: true });
    const zero = generate({ maxLines: 0 });

    expect(zero.totalLines).toBe(full.totalLines);
    expect(zero.shownLines).toBe(full.shownLines);
    expect(zero.truncated).toBe(false);
    expect(zero.pageContent).toBe(full.pageContent);
  });

  it('skips offset nodes without assigning refs to them', () => {
    const result = generate({ maxLines: 10, offset: 500 });
    const refs = [...result.pageContent.matchAll(/ref=(ref_\d+)/g)].map((m) => m[1]);

    // The traversal skipped 500 included nodes, so the first built ref is ref_1.
    expect(refs[0]).toBe('ref_1');
    expect(result.stats.included).toBe(602);
  });

  it('caps totalLines at the hard node limit', () => {
    render(3000); // ~6002 included nodes > MAX_NODES (4000)
    loadHelper();
    const result = generate({});

    expect(result.totalLines).toBe(4000);
    expect(result.shownLines).toBe(300);
    expect(result.truncated).toBe(true);
    expect(result.stats.included).toBe(4000);
  });
});

describe('accessibility tree helper payload caps', () => {
  it('caps emitted attribute values and keeps lines single-line', () => {
    const longId = 'id' + 'x'.repeat(300);
    const longHref = 'https://example.com/' + 'y'.repeat(400);
    document.body.innerHTML = `<a id="${longId}" href="${longHref}" data-testid="${'z'.repeat(250)}">Link</a>`;
    loadHelper();
    const result = generate({ full: true });
    const line = lines(result).find((entry) => entry.includes('link')) || result.pageContent;

    const idMatch = line.match(/ id="([^"]*)"/);
    const hrefMatch = line.match(/ href="([^"]*)"/);
    const testIdMatch = line.match(/ data-testid="([^"]*)"/);
    expect(idMatch).toBeTruthy();
    expect(hrefMatch).toBeTruthy();
    expect(testIdMatch).toBeTruthy();
    expect(idMatch![1].length).toBeLessThanOrEqual(160);
    expect(idMatch![1].endsWith('...')).toBe(true);
    expect(hrefMatch![1].length).toBeLessThanOrEqual(160);
    expect(hrefMatch![1].endsWith('...')).toBe(true);
    expect(testIdMatch![1].length).toBeLessThanOrEqual(160);
    expect(line).not.toContain('\n');
    expect(result.limits!.maxAttrValue).toBe(160);
  });

  it('bounds the visited-node work budget for excluded nodes', () => {
    // Excluded wrappers (no role/label/interactive) still cost getComputedStyle.
    document.body.innerHTML = `<div>${Array.from(
      { length: 40 },
      (_, i) => `<div data-pad="${i}"></div>`,
    ).join('')}</div>`;
    loadHelper();
    const result = generate({ full: true, maxVisitedNodes: 10 });

    expect(result.stopped).toBe(true);
    expect(result.stopReason).toBe('visited_limit');
    expect(result.truncated).toBe(true);
    expect(result.stats.visited).toBe(10);
    expect(result.limits!.maxVisitedNodes).toBe(10);
    expect(result.stats.included).toBeLessThan(41);
  });

  it('marks truncated:true and reports stop metadata when the node cap is hit in full mode', () => {
    render(2100);
    loadHelper();
    const result = generate({ full: true });

    expect(result.totalLines).toBe(4000);
    expect(result.stopped).toBe(true);
    expect(result.stopReason).toBe('node_limit');
    expect(result.truncated).toBe(true);
    expect(result.nextOffset).toBeNull();
    expect(result.limits!.maxNodes).toBe(4000);
    expect(result.stats.visited).toBeLessThanOrEqual(20000);
  });
});
