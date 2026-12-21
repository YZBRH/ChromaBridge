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

const CSSStub = {
  escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`),
};

function loadHelper(): void {
  const w = window as any;
  delete w.__ACCESSIBILITY_TREE_HELPER_INITIALIZED__;
  delete w.__generateAccessibilityTree;
  w.__claudeElementMap = {};
  w.__claudeRefCounter = 0;

  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 10,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => 10,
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
  );
  fn(
    window,
    document,
    Node,
    Element,
    CSSStub,
    { runtime: { onMessage: { addListener() {} } } },
    performance,
  );
}

function render(): void {
  document.body.innerHTML = [
    '<button id="pressed" aria-pressed="true" aria-expanded="false">Alpha</button>',
    '<div id="collapsed" role="button" aria-expanded="false">Collapsed</div>',
    '<input id="check" type="checkbox" checked aria-required="true">',
    '<div id="notChecked" role="checkbox" aria-checked="false">Delta</div>',
    '<input id="ro" type="text" readonly>',
    '<select id="sel"><option id="opt" selected>One</option><option>Two</option></select>',
    '<div id="ariaSel" role="option" aria-selected="true">Beta</div>',
    '<input id="focus" type="text">',
    '<div id="plain">Gamma</div>',
  ].join('');
}

function lines(): string[] {
  const result = (window as any).__generateAccessibilityTree('all', { full: true });
  return String(result.pageContent || '').split('\n');
}

function lineContaining(fragment: string): string {
  const found = lines().find((line) => line.includes(fragment));
  if (!found) throw new Error(`No line contains ${fragment}`);
  return found;
}

beforeEach(() => {
  loadHelper();
  render();
  (document.getElementById('focus') as HTMLInputElement).focus();
});

describe('accessibility state flags', () => {
  it('emits truthy flags after the existing suffix', () => {
    const pressed = lineContaining('"Alpha"');
    expect(pressed).toContain('pressed');
    expect(pressed).not.toContain('expanded');

    const checkbox = lines().find((line) => /-\s+checkbox/.test(line));
    expect(checkbox).toBeDefined();
    expect(checkbox).toContain('checked');
    expect(checkbox).toContain('required');

    const readonly = lines().find((line) => /-\s+textbox/.test(line) && line.includes('readonly'));
    expect(readonly).toBeDefined();

    expect(lineContaining('"Beta"')).toContain('selected');

    const selectedOption = lines().find(
      (line) => line.includes('"One"') && line.includes('selected'),
    );
    expect(selectedOption).toBeDefined();

    const focused = lines().find((line) => /-\s+textbox/.test(line) && line.includes('focused'));
    expect(focused).toBeDefined();
  });

  it('does not emit flags for false or unset state', () => {
    expect(lineContaining('"Collapsed"')).not.toContain('expanded');
    expect(lineContaining('"Delta"')).not.toContain('checked');

    const plain = lineContaining('"Gamma"');
    for (const flag of [
      'checked',
      'selected',
      'expanded',
      'pressed',
      'required',
      'readonly',
      'focused',
    ]) {
      expect(plain).not.toMatch(new RegExp(`(^|\\s)${flag}(\\s|$)`));
    }
  });
});
