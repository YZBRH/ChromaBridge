// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const helperSource = readFileSync(
  path.join(testDir, '../../inject-scripts/fill-helper.js'),
  'utf8',
);

type MessageListener = (request: any, sender: any, sendResponse: (value: any) => void) => unknown;

function loadHelper(): MessageListener {
  const w = window as any;
  delete w.__FILL_HELPER_INITIALIZED__;
  w.__claudeElementMap = {};

  let listener: MessageListener | null = null;
  const chromeStub = {
    runtime: {
      onMessage: {
        addListener(fn: MessageListener) {
          listener = fn;
        },
      },
    },
  };

  // jsdom has no layout engine. Give every element a stable, non-zero box so
  // the shared actionability wait reaches the stable-visible branch.
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() {
      return {
        x: 0,
        y: 0,
        width: 100,
        height: 20,
        top: 0,
        right: 100,
        bottom: 20,
        left: 0,
        toJSON() {},
      };
    },
  });

  // Make the helper use its documented no-hit-test fallback.
  try {
    delete (document as any).elementFromPoint;
  } catch {
    (document as any).elementFromPoint = undefined;
  }

  const run = new Function(
    'window',
    'document',
    'Node',
    'Element',
    'CSS',
    'chrome',
    'performance',
    helperSource,
  ) as (...args: any[]) => void;
  run(
    window,
    document,
    Node,
    Element,
    { escape: (value: string) => value },
    chromeStub,
    performance,
  );

  if (!listener) throw new Error('fill-helper did not register a message listener');
  return listener;
}

function batch(listener: MessageListener, request: Record<string, any>): Promise<any> {
  return new Promise((resolve) => {
    const returned = listener({ action: 'fillFormBatch', ...request }, {}, resolve);
    if (returned !== true && !request.__keepOpen) resolve(undefined);
  });
}

let listener: MessageListener;

beforeEach(() => {
  document.body.innerHTML = '';
  listener = loadHelper();
});

describe('fill-helper batch: label resolution', () => {
  it('resolves label[for], wrapping label, aria-label, aria-labelledby, placeholder and name', async () => {
    document.body.innerHTML = `
      <label for="email">Email</label><input id="email">
      <label>Nickname <input id="nick"></label>
      <input id="phone" aria-label="Phone">
      <span id="city-label">City</span><input id="city" aria-labelledby="city-label">
      <input id="search" placeholder="Search terms">
      <input id="uid" name="user_id">
    `;

    const response = await batch(listener, {
      targets: [
        { kind: 'field', index: 0, label: 'Email', value: 'a@b.c' },
        { kind: 'field', index: 1, label: 'Nickname', value: 'nick' },
        { kind: 'field', index: 2, label: 'Phone', value: '123' },
        { kind: 'field', index: 3, label: 'City', value: 'Paris' },
        { kind: 'field', index: 4, label: 'Search terms', value: 'hello' },
        { kind: 'field', index: 5, name: 'user_id', value: '42' },
      ],
    });

    expect(response.ok).toBe(true);
    expect(response.results.map((r: any) => r.success)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect((document.getElementById('email') as HTMLInputElement).value).toBe('a@b.c');
    expect((document.getElementById('nick') as HTMLInputElement).value).toBe('nick');
    expect((document.getElementById('phone') as HTMLInputElement).value).toBe('123');
    expect((document.getElementById('city') as HTMLInputElement).value).toBe('Paris');
    expect((document.getElementById('search') as HTMLInputElement).value).toBe('hello');
    expect((document.getElementById('uid') as HTMLInputElement).value).toBe('42');
  });

  it('matches case-insensitively and accepts a unique substring, but rejects ambiguous substring', async () => {
    document.body.innerHTML = `
      <label for="one">Work email address</label><input id="one">
      <label for="two">Personal email alias</label><input id="two">
    `;

    const unique = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'work EMAIL', value: 'x' }],
    });
    expect(unique.results[0].success).toBe(true);
    expect((document.getElementById('one') as HTMLInputElement).value).toBe('x');

    const ambiguous = await batch(listener, {
      targets: [{ kind: 'fillJson', index: 0, key: 'email', value: 'y' }],
    });
    expect(ambiguous.results[0].success).toBe(false);
    expect(ambiguous.results[0].error).toMatch(/ambiguous/i);
    expect(ambiguous.results[0].candidates).toHaveLength(2);
  });

  it('does not borrow a neighbouring button label for an already-labelled control', async () => {
    document.body.innerHTML = `
      <button id="next">Continue</button>
      <div id="combo" role="combobox" aria-label="Framework" tabindex="0"></div>
    `;
    let clicked = 0;
    document.getElementById('next')!.addEventListener('click', () => {
      clicked += 1;
    });

    const response = await batch(listener, {
      targets: [],
      advance: { label: 'Continue' },
    });

    expect(response.ok).toBe(true);
    expect(response.results[0].success).toBe(true);
    expect(response.results[0].widget).toBe('button');
    expect(clicked).toBe(1);
  });
});

describe('fill-helper batch: fillJson', () => {
  it('supports Label#2 duplicate selection and clicks values equal to "click"', async () => {
    document.body.innerHTML = `
      <label for="a">Name</label><input id="a">
      <label for="b">Name</label><input id="b">
      <button id="submit">Submit order</button>
    `;
    let clicked = 0;
    document.getElementById('submit')!.addEventListener('click', () => {
      clicked += 1;
    });

    const response = await batch(listener, {
      targets: [
        { kind: 'fillJson', index: 0, key: 'Name#1', value: 'first' },
        { kind: 'fillJson', index: 1, key: 'Name#2', value: 'second' },
        { kind: 'fillJson', index: 2, key: 'Submit order', value: 'click' },
      ],
    });

    expect(response.results.map((r: any) => r.success)).toEqual([true, true, true]);
    expect((document.getElementById('a') as HTMLInputElement).value).toBe('first');
    expect((document.getElementById('b') as HTMLInputElement).value).toBe('second');
    expect(clicked).toBe(1);
  });

  it('reports an out-of-range duplicate index with candidates', async () => {
    document.body.innerHTML = '<label for="a">Name</label><input id="a">';
    const response = await batch(listener, {
      targets: [{ kind: 'fillJson', index: 0, key: 'Name#3', value: 'x' }],
    });
    expect(response.results[0].success).toBe(false);
    expect(response.results[0].error).toMatch(/out of range/i);
    expect(response.results[0].candidates).toHaveLength(1);
  });
});

describe('fill-helper batch: probe and dryRun', () => {
  it('probes widget kinds and drivers without mutating values', async () => {
    document.body.innerHTML = `
      <input id="text">
      <select id="select"><option value="a">A</option></select>
      <input id="check" type="checkbox">
      <input id="range" type="range">
      <input id="date" type="date">
      <input id="file" type="file">
      <div id="ce" contenteditable="true"></div>
      <div id="combo" role="combobox"></div>
      <div id="react" class="react-select__control"></div>
      <div id="slider" role="slider" aria-valuemin="0" aria-valuemax="100"></div>
    `;

    const selectors = [
      '#text',
      '#select',
      '#check',
      '#range',
      '#date',
      '#file',
      '#ce',
      '#combo',
      '#react',
      '#slider',
    ];
    const response = await batch(listener, {
      mode: 'probe',
      targets: selectors.map((selector, index) => ({
        kind: 'field',
        index,
        selector,
        value: 'v',
      })),
    });

    expect(response.ok).toBe(true);
    const bySelector = Object.fromEntries(
      response.results.map((result: any) => [result.target, result]),
    );
    expect(selectors.map((selector) => bySelector[`selector "${selector}"`].widget)).toEqual([
      'text',
      'select',
      'checkbox',
      'range',
      'date',
      'file',
      'contenteditable',
      'combobox',
      'custom-select',
      'slider',
    ]);
    expect(selectors.map((selector) => bySelector[`selector "${selector}"`].driver)).toEqual([
      'native-setter',
      'native-setter',
      'native-click',
      'native-setter',
      'native-setter',
      'file-input',
      'contenteditable-insert',
      'keyboard-select',
      'keyboard-select',
      'aria-slider',
    ]);
    expect(response.results.every((result: any) => result.planned === true)).toBe(true);
    expect((document.querySelector('#text') as HTMLInputElement).value).toBe('');
  });

  it('dryRun returns the planned action/driver without changing the page', async () => {
    document.body.innerHTML = `
      <label for="email">Email</label><input id="email">
      <label for="agree">Agree</label><input id="agree" type="checkbox">
    `;

    const response = await batch(listener, {
      mode: 'dryRun',
      targets: [
        { kind: 'field', index: 0, label: 'Email', value: 'a@b.c' },
        { kind: 'field', index: 1, label: 'Agree', value: false },
      ],
    });

    expect(response.results[0]).toMatchObject({
      success: true,
      action: 'fill',
      widget: 'text',
      driver: 'native-setter',
      planned: true,
    });
    expect(response.results[1]).toMatchObject({
      success: true,
      action: 'uncheck',
      widget: 'checkbox',
      driver: 'native-click',
    });
    expect((document.getElementById('email') as HTMLInputElement).value).toBe('');
    expect((document.getElementById('agree') as HTMLInputElement).checked).toBe(false);
  });

  it('detects tags and ARIA sliders with executable drivers', async () => {
    document.body.innerHTML = `
      <div id="tags" class="tags-input"><input placeholder="Add tag"></div>
      <div id="slider" role="slider" aria-valuemin="0" aria-valuemax="100"></div>
    `;

    const probe = await batch(listener, {
      mode: 'probe',
      targets: [
        { kind: 'field', index: 0, selector: '#tags', value: 'x' },
        { kind: 'field', index: 1, selector: '#slider', value: '50' },
      ],
    });
    expect(probe.results[0]).toMatchObject({
      success: true,
      widget: 'tags',
      driver: 'tags-enter',
    });
    expect(probe.results[1]).toMatchObject({
      success: true,
      widget: 'slider',
      driver: 'aria-slider',
    });

    const dryRun = await batch(listener, {
      mode: 'dryRun',
      targets: [{ kind: 'field', index: 0, selector: '#slider', value: '50' }],
    });
    expect(dryRun.results[0]).toMatchObject({
      success: true,
      widget: 'slider',
      driver: 'aria-slider',
      planned: true,
    });
  });
});

describe('fill-helper batch: native controls', () => {
  it('uses the native prototype setter and fires input/change events', async () => {
    document.body.innerHTML = '<label for="email">Email</label><input id="email">';
    const input = document.getElementById('email') as HTMLInputElement;
    const onInput = vi.fn();
    const onChange = vi.fn();
    input.addEventListener('input', onInput);
    input.addEventListener('change', onChange);

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Email', value: 'hello' }],
    });

    expect(response.results[0]).toMatchObject({
      success: true,
      widget: 'text',
      driver: 'native-setter',
    });
    expect(input.value).toBe('hello');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('checks and unchecks checkboxes', async () => {
    document.body.innerHTML = '<label for="agree">Agree</label><input id="agree" type="checkbox">';
    const checkbox = document.getElementById('agree') as HTMLInputElement;

    const checked = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Agree', value: true, action: 'check' }],
    });
    expect(checked.results[0].success).toBe(true);
    expect(checkbox.checked).toBe(true);

    const unchecked = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Agree', value: false, action: 'uncheck' }],
    });
    expect(unchecked.results[0].success).toBe(true);
    expect(checkbox.checked).toBe(false);
  });

  it('selects by value or text and lists available options when missing', async () => {
    document.body.innerHTML = `
      <label for="plan">Plan</label>
      <select id="plan">
        <option value="free">Free</option>
        <option value="pro">Pro</option>
      </select>
    `;
    const select = document.getElementById('plan') as HTMLSelectElement;

    const ok = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Plan', value: 'Pro', action: 'select' }],
    });
    expect(ok.results[0].success).toBe(true);
    expect(select.value).toBe('pro');

    const missing = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Plan', value: 'Enterprise', action: 'select' }],
    });
    expect(missing.results[0].success).toBe(false);
    expect(missing.results[0].error).toContain('Available options');
    expect(missing.results[0].error).toContain('pro');
  });

  it('matches select values/text case-insensitively and rejects ambiguous loose matches', async () => {
    document.body.innerHTML = `
      <label for="plan">Plan</label>
      <select id="plan">
        <option value="free">Free</option>
        <option value="pro">Professional</option>
      </select>
      <label for="ambiguous">Ambiguous</label>
      <select id="ambiguous">
        <option value="a">Alpha</option>
        <option value="b">ALPHA</option>
      </select>
    `;
    const plan = document.getElementById('plan') as HTMLSelectElement;

    const byText = await batch(listener, {
      targets: [
        { kind: 'field', index: 0, label: 'Plan', value: 'professional', action: 'select' },
      ],
    });
    expect(byText.results[0].success).toBe(true);
    expect(plan.value).toBe('pro');

    const byValue = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Plan', value: 'PRO', action: 'select' }],
    });
    expect(byValue.results[0].success).toBe(true);
    expect(plan.value).toBe('pro');

    const ambiguous = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Ambiguous', value: 'alpha', action: 'select' }],
    });
    expect(ambiguous.results[0].success).toBe(false);
    expect(ambiguous.results[0].error).toMatch(/ambiguous/i);
    expect(ambiguous.results[0].error).toContain('Available options');
  });

  it('prefers an exact select match over case-insensitive duplicates', async () => {
    document.body.innerHTML = `
      <label for="plan">Plan</label>
      <select id="plan">
        <option value="a">Basic</option>
        <option value="b">BASIC</option>
      </select>
    `;
    const plan = document.getElementById('plan') as HTMLSelectElement;
    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Plan', value: 'BASIC', action: 'select' }],
    });
    expect(response.results[0].success).toBe(true);
    expect(plan.value).toBe('b');
  });

  it('fills contenteditable with insertText fallback and input events', async () => {
    document.body.innerHTML =
      '<label for="note">Note</label><div id="note" contenteditable="true"></div>';
    const note = document.getElementById('note') as HTMLElement;
    const onInput = vi.fn();
    note.addEventListener('input', onInput);

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Note', value: 'hello world' }],
    });

    expect(response.results[0]).toMatchObject({
      success: true,
      widget: 'contenteditable',
      driver: 'contenteditable-insert',
    });
    expect(note.textContent).toBe('hello world');
    expect(onInput).toHaveBeenCalled();
  });
});

describe('fill-helper batch: custom widgets', () => {
  it('opens an ARIA combobox and clicks the matching option', async () => {
    document.body.innerHTML = '<div id="combo" role="combobox">Choose</div>';
    const combo = document.getElementById('combo') as HTMLElement;
    let chosen = '';

    combo.addEventListener('click', () => {
      if (document.getElementById('options')) return;
      const list = document.createElement('ul');
      list.id = 'options';
      list.setAttribute('role', 'listbox');
      for (const label of ['Alpha', 'Beta']) {
        const item = document.createElement('li');
        item.setAttribute('role', 'option');
        item.textContent = label;
        item.addEventListener('click', () => {
          chosen = label;
        });
        list.appendChild(item);
      }
      document.body.appendChild(list);
    });

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#combo', value: 'Beta', action: 'select' }],
    });

    expect(response.results[0]).toMatchObject({
      success: true,
      widget: 'combobox',
      driver: 'keyboard-select',
    });
    expect(chosen).toBe('Beta');
  });

  it('reports a bounded failure when a custom select opens no options', async () => {
    document.body.innerHTML = '<div id="combo" role="combobox">Choose</div>';
    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#combo', value: 'Beta', action: 'select' }],
    });
    expect(response.results[0].success).toBe(false);
    expect(response.results[0].error).toMatch(/did not open/i);
  });

  it('rejects upload actions with a pointer to chrome_upload_file', async () => {
    document.body.innerHTML = '<input id="file" type="file">';
    const response = await batch(listener, {
      targets: [
        { kind: 'field', index: 0, selector: '#file', value: '/tmp/a.txt', action: 'upload' },
      ],
    });
    expect(response.results[0].success).toBe(false);
    expect(response.results[0].error).toContain('chrome_upload_file');
  });
});

describe('fill-helper batch: open shadow roots', () => {
  it('resolves a label and control inside a shadow root', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<label for="shadow-email">Shadow Email</label><input id="shadow-email">';

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Shadow Email', value: 'deep@x.test' }],
    });

    expect(response.results[0]).toMatchObject({ success: true, widget: 'text' });
    expect((shadow.querySelector('#shadow-email') as HTMLInputElement).value).toBe('deep@x.test');
  });

  it('walks nested shadow roots and resolves aria-labelledby within the same root', async () => {
    const outerHost = document.createElement('div');
    document.body.appendChild(outerHost);
    const outer = outerHost.attachShadow({ mode: 'open' });
    outer.innerHTML = '<div id="inner-host"></div>';
    const innerHost = outer.querySelector('#inner-host') as HTMLElement;
    const inner = innerHost.attachShadow({ mode: 'open' });
    inner.innerHTML =
      '<span id="deep-label">Deep Field</span><input id="deep" aria-labelledby="deep-label">';

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Deep Field', value: 'nested' }],
    });

    expect(response.results[0].success).toBe(true);
    expect((inner.querySelector('#deep') as HTMLInputElement).value).toBe('nested');
  });

  it('discovers duplicate labels across light and shadow DOM for #N disambiguation', async () => {
    document.body.innerHTML = '<label for="light-name">Name</label><input id="light-name">';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<label for="shadow-name">Name</label><input id="shadow-name">';

    const first = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Name', value: 'light' }],
    });
    expect(first.results[0].success).toBe(true);
    expect((document.getElementById('light-name') as HTMLInputElement).value).toBe('light');

    const second = await batch(listener, {
      targets: [{ kind: 'field', index: 0, label: 'Name#2', value: 'shadow' }],
    });
    expect(second.results[0].success).toBe(true);
    expect((shadow.querySelector('#shadow-name') as HTMLInputElement).value).toBe('shadow');
  });
});

describe('fill-helper batch: tags and ARIA sliders', () => {
  function wireTags(input: HTMLElement, container: HTMLElement): void {
    input.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key !== 'Enter') return;
      const raw = (input as HTMLInputElement).value.trim();
      if (!raw) return;
      const chip = document.createElement('span');
      chip.className = 'tag';
      chip.textContent = raw;
      container.appendChild(chip);
      (input as HTMLInputElement).value = '';
    });
  }

  it('adds tags with Enter, verifies the chip, and splits comma-separated values', async () => {
    document.body.innerHTML =
      '<div id="tags" class="tags-input"><input id="tag-input" placeholder="Add tag"></div>';
    const container = document.getElementById('tags') as HTMLElement;
    const input = document.getElementById('tag-input') as HTMLInputElement;
    wireTags(input, container);

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#tags', value: 'React, Vue' }],
    });

    expect(response.results[0]).toMatchObject({
      success: true,
      widget: 'tags',
      driver: 'tags-enter',
    });
    expect(Array.from(container.querySelectorAll('.tag')).map((chip) => chip.textContent)).toEqual([
      'React',
      'Vue',
    ]);
    expect(input.value).toBe('');
  });

  it('does not add a duplicate chip', async () => {
    document.body.innerHTML =
      '<div id="tags" class="tags-input"><span class="tag">React</span><input id="tag-input"></div>';
    const container = document.getElementById('tags') as HTMLElement;
    const input = document.getElementById('tag-input') as HTMLInputElement;
    wireTags(input, container);

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#tags', value: 'react' }],
    });

    expect(response.results[0].success).toBe(true);
    expect(container.querySelectorAll('.tag')).toHaveLength(1);
  });

  it('fails clearly when the tags widget does not accept the value', async () => {
    document.body.innerHTML = '<div id="tags" class="tags-input"><input id="tag-input"></div>';

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#tags', value: 'Orphan' }],
    });

    expect(response.results[0]).toMatchObject({
      success: false,
      widget: 'tags',
      driver: 'tags-enter',
    });
    expect(response.results[0].error).toMatch(/did not accept/i);
  });

  it('sets an ARIA slider value and verifies aria-valuenow readback', async () => {
    document.body.innerHTML =
      '<div id="slider" role="slider" aria-valuemin="0" aria-valuemax="100" aria-valuenow="20"></div>';
    const slider = document.getElementById('slider') as HTMLElement;

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#slider', value: 50 }],
    });

    expect(response.results[0]).toMatchObject({
      success: true,
      widget: 'slider',
      driver: 'aria-slider',
      value: 50,
    });
    expect(slider.getAttribute('aria-valuenow')).toBe('50');
  });

  it('reports unsupported-custom when the ARIA slider readback cannot be verified', async () => {
    document.body.innerHTML =
      '<div id="slider" role="slider" aria-valuemin="0" aria-valuemax="100" aria-valuenow="20"></div>';
    const slider = document.getElementById('slider') as HTMLElement;
    slider.addEventListener('input', () => {
      slider.setAttribute('aria-valuenow', '20');
    });

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#slider', value: 50 }],
    });

    expect(response.results[0]).toMatchObject({
      success: false,
      widget: 'slider',
      driver: 'unsupported-custom',
    });
    expect(response.results[0].error).toMatch(/did not match/i);
  });

  it('rejects non-numeric ARIA slider values', async () => {
    document.body.innerHTML =
      '<div id="slider" role="slider" aria-valuemin="0" aria-valuemax="100"></div>';

    const response = await batch(listener, {
      targets: [{ kind: 'field', index: 0, selector: '#slider', value: 'loud' }],
    });

    expect(response.results[0]).toMatchObject({
      success: false,
      widget: 'slider',
      driver: 'unsupported-custom',
    });
    expect(response.results[0].error).toMatch(/numeric/i);
  });
});

describe('fill-helper batch: sequencing', () => {
  it('honours stopOnError and clicks an advance control by visible label', async () => {
    document.body.innerHTML = `
      <label for="email">Email</label><input id="email">
      <button id="next">Next</button>
    `;
    let nextClicks = 0;
    document.getElementById('next')!.addEventListener('click', () => {
      nextClicks += 1;
    });

    const stopped = await batch(listener, {
      stopOnError: true,
      targets: [
        { kind: 'field', index: 0, selector: '#missing', value: 'x' },
        { kind: 'field', index: 1, label: 'Email', value: 'y' },
      ],
      advance: { label: 'Next' },
    });
    expect(stopped.results).toHaveLength(1);
    expect(stopped.results[0].success).toBe(false);
    expect((document.getElementById('email') as HTMLInputElement).value).toBe('');

    const continued = await batch(listener, {
      targets: [
        { kind: 'field', index: 0, selector: '#missing', value: 'x' },
        { kind: 'field', index: 1, label: 'Email', value: 'y' },
      ],
      advance: { label: 'Next' },
    });
    expect(continued.results.map((r: any) => r.success)).toEqual([false, true, true]);
    expect((document.getElementById('email') as HTMLInputElement).value).toBe('y');
    expect(nextClicks).toBe(1);
  });

  it('skips the advance click in probe/dryRun modes', async () => {
    document.body.innerHTML = '<button id="next">Next</button>';
    let clicks = 0;
    document.getElementById('next')!.addEventListener('click', () => {
      clicks += 1;
    });

    const response = await batch(listener, {
      mode: 'dryRun',
      targets: [],
      advance: { label: 'Next' },
    });
    expect(response.results[0]).toMatchObject({
      action: 'advance',
      success: true,
      planned: true,
    });
    expect(clicks).toBe(0);
  });
});
