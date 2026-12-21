// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildUserScriptFromMarker, type MarkerScriptSource } from 'chromabridge-shared';

function marker(partial: Partial<MarkerScriptSource>): MarkerScriptSource {
  return {
    id: 'm1',
    name: 'marker',
    url: 'https://a.test/',
    origin: 'https://a.test',
    host: 'a.test',
    path: '/',
    matchType: 'prefix',
    selector: '#target',
    selectorType: 'css',
    scriptAction: 'click',
    ...partial,
  };
}

/** Execute generated code without leaving the 2 s re-apply interval behind. */
function run(code: string): void {
  const originalSetInterval = globalThis.setInterval;
  globalThis.setInterval = (() => 0) as unknown as typeof setInterval;
  try {
    new Function(code)();
  } finally {
    globalThis.setInterval = originalSetInterval;
  }
}

beforeEach(() => {
  delete (window as any).__cmp_us_marker_runs__;
  document.body.innerHTML = '';
});

afterEach(() => {
  delete (window as any).__cmp_us_marker_runs__;
});

describe('buildUserScriptFromMarker actions', () => {
  it('acts on the first match only unless list mode is on', () => {
    document.body.innerHTML = '<button id="a">a</button><button class="target">b</button>';
    const clicks: string[] = [];
    document.querySelectorAll('button').forEach((button) => {
      button.addEventListener('click', () => clicks.push(button.textContent ?? ''));
    });

    run(buildUserScriptFromMarker(marker({ selector: 'button' }))!.code);
    expect(clicks).toEqual(['a']);
  });

  it('acts on every match in list mode', () => {
    document.body.innerHTML = '<button id="a">a</button><button class="target">b</button>';
    const clicks: string[] = [];
    document.querySelectorAll('button').forEach((button) => {
      button.addEventListener('click', () => clicks.push(button.textContent ?? ''));
    });

    run(buildUserScriptFromMarker(marker({ selector: 'button', listMode: true }))!.code);
    expect(clicks).toEqual(['a', 'b']);
  });

  it('does not fire a second time when the same script runs twice', () => {
    document.body.innerHTML = '<button id="target">a</button>';
    let clicks = 0;
    document.getElementById('target')!.addEventListener('click', () => (clicks += 1));

    const code = buildUserScriptFromMarker(marker({ selector: '#target' }))!.code;
    run(code);
    run(code);
    expect(clicks).toBe(1);
  });

  it('writes form values and dispatches input for input elements', () => {
    document.body.innerHTML = '<input id="target" value="" />';
    const input = document.getElementById('target') as HTMLInputElement;
    let inputEvents = 0;
    input.addEventListener('input', () => (inputEvents += 1));

    run(
      buildUserScriptFromMarker(
        marker({ selector: '#target', scriptAction: 'text', scriptValue: 'hello' }),
      )!.code,
    );
    expect(input.value).toBe('hello');
    expect(inputEvents).toBe(1);
  });
});
