// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const accessibilitySource = readFileSync(
  path.join(testDir, '../../inject-scripts/accessibility-tree-helper.js'),
  'utf8',
);
const clickSource = readFileSync(
  path.join(testDir, '../../inject-scripts/click-helper.js'),
  'utf8',
);

type Listener = (request: any, sender: any, sendResponse: (response: any) => void) => any;

let labelListener: Listener | null = null;
let clickListener: Listener | null = null;

const CSSStub = {
  escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`),
};

function stubLayout(): void {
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
  Object.defineProperty(Element.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 10,
      height: 10,
      right: 10,
      bottom: 10,
      toJSON: () => ({}),
    }),
  });
  (Element.prototype as any).scrollIntoView = () => undefined;
}

function loadAccessibilityHelper(): void {
  const w = window as any;
  delete w.__ACCESSIBILITY_TREE_HELPER_INITIALIZED__;
  w.__claudeElementMap = {};
  w.__claudeRefCounter = 0;
  const chromeStub = {
    runtime: {
      onMessage: {
        addListener: (fn: Listener) => {
          labelListener = fn;
        },
      },
    },
  };
  const fn = new Function(
    'window',
    'document',
    'Node',
    'Element',
    'CSS',
    'chrome',
    'performance',
    accessibilitySource,
  );
  fn(window, document, Node, Element, CSSStub, chromeStub, performance);
}

function loadClickHelper(): void {
  const w = window as any;
  delete w.__CLICK_HELPER_INITIALIZED__;
  // jsdom's MouseEvent rejects a `view` that is not its internal Window, so
  // use a minimal Event subclass; the helper only relies on the event type.
  class TestMouseEvent extends Event {
    constructor(type: string, init?: EventInit) {
      super(type, init);
    }
  }
  const chromeStub = {
    runtime: {
      onMessage: {
        addListener: (fn: Listener) => {
          clickListener = fn;
        },
      },
    },
  };
  const fn = new Function(
    'window',
    'document',
    'Element',
    'MouseEvent',
    'chrome',
    'performance',
    clickSource,
  );
  fn(window, document, Element, TestMouseEvent, chromeStub, performance);
}

function lookup(payload: Record<string, any>): any {
  if (!labelListener) throw new Error('accessibility listener not registered');
  let response: any = undefined;
  labelListener({ action: 'findRefByLabel', ...payload }, {}, (value) => {
    response = value;
  });
  return response;
}

function click(payload: Record<string, any>): Promise<any> {
  if (!clickListener) throw new Error('click listener not registered');
  return new Promise((resolve) => {
    clickListener!({ action: 'clickElement', timeout: 1000, ...payload }, {}, resolve);
  });
}

beforeEach(() => {
  labelListener = null;
  clickListener = null;
  stubLayout();
});

describe('accessibility helper findRefByLabel', () => {
  beforeEach(() => {
    document.body.innerHTML = [
      '<button id="save">Save</button>',
      '<button id="save2">Save draft</button>',
      '<a id="saveLink" href="#target">Save</a>',
      '<div id="roleSave" role="button">Save custom</div>',
      '<button id="hiddenSave" style="display:none">Save hidden</button>',
      '<button id="caseSave">SAVE ALL</button>',
    ].join('');
    loadAccessibilityHelper();
  });

  it('returns the first visible interactive match in DOM order', () => {
    const result = lookup({ label: 'Save' });
    expect(result.success).toBe(true);
    expect(result.ref).toMatch(/^ref_\d+$/);
    expect(result.label).toBe('Save');
    expect(result.role).toBe('button');
    // save, save2, saveLink, roleSave are all visible+interactive.
    expect(result.matchCount).toBe(4);
  });

  it('filters by role, including a string array', () => {
    const link = lookup({ label: 'Save', role: 'link' });
    expect(link.success).toBe(true);
    expect(link.role).toBe('link');
    expect(link.matchCount).toBe(1);

    const secondButton = lookup({ label: 'Save', role: ['button'], nth: 1 });
    expect(secondButton.success).toBe(true);
    expect(secondButton.label).toBe('Save draft');
    expect(secondButton.matchCount).toBe(3);
  });

  it('supports nth and case-insensitive matching', () => {
    const result = lookup({ label: 'save all', caseInsensitive: true });
    expect(result.success).toBe(true);
    expect(result.label).toBe('SAVE ALL');

    const outOfRange = lookup({ label: 'Save', role: 'link', nth: 2 });
    expect(outOfRange.success).toBe(false);
    expect(outOfRange.message).toMatch(/out of range/i);
    expect(outOfRange.candidates).toHaveLength(1);
  });

  it('ignores hidden elements and reports no match', () => {
    const hidden = lookup({ label: 'Save hidden' });
    expect(hidden.success).toBe(false);
    expect(hidden.matchCount).toBe(0);
    expect(hidden.candidates).toEqual([]);

    const missing = lookup({ label: 'Does not exist' });
    expect(missing.success).toBe(false);
    expect(missing.matchCount).toBe(0);
  });

  it('reuses the existing ref for the same element', () => {
    const first = lookup({ label: 'Save draft' });
    const second = lookup({ label: 'Save draft' });
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(second.ref).toBe(first.ref);
  });
});

describe('click-helper strategies', () => {
  let button: HTMLButtonElement;

  beforeEach(() => {
    document.body.innerHTML = '<button id="btn">Click me</button>';
    button = document.getElementById('btn') as HTMLButtonElement;
    (document as any).elementFromPoint = () => button;
    button.click = vi.fn();
    loadClickHelper();
  });

  it('uses the synthetic event sequence by default', async () => {
    const dispatch = vi.spyOn(button, 'dispatchEvent');
    const result = await click({ selector: '#btn' });

    expect(result.success).toBe(true);
    expect(result.strategy).toBe('events');
    expect(button.click).not.toHaveBeenCalled();
    const types = dispatch.mock.calls.map(([event]) => (event as Event).type);
    expect(types).toEqual(expect.arrayContaining(['mousedown', 'mouseup', 'click']));
  });

  it('uses element.click() for native strategy', async () => {
    const dispatch = vi.spyOn(button, 'dispatchEvent');
    const result = await click({ selector: '#btn', strategy: 'native' });

    expect(result.success).toBe(true);
    expect(result.strategy).toBe('native');
    expect(button.click).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('runs both paths for events+native', async () => {
    const dispatch = vi.spyOn(button, 'dispatchEvent');
    const result = await click({ selector: '#btn', strategy: 'events+native' });

    expect(result.success).toBe(true);
    expect(result.strategy).toBe('events+native');
    expect(button.click).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalled();
  });

  it('ignores strategy for coordinate clicks', async () => {
    const result = await click({ coordinates: { x: 5, y: 5 }, strategy: 'native' });
    expect(result.success).toBe(true);
    expect(result.strategy).toBe('coordinates');
    expect(button.click).not.toHaveBeenCalled();
  });
});
