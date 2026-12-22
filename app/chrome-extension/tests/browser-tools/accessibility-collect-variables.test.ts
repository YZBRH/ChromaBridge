// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const helperSource = readFileSync(
  path.join(testDir, '../../inject-scripts/accessibility-tree-helper.js'),
  'utf8',
);

const CSSStub = {
  escape: (value: string) => String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`),
};

type MessageListener = (
  request: Record<string, unknown>,
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => boolean | void;

function loadHelper(): MessageListener {
  const w = window as any;
  delete w.__ACCESSIBILITY_TREE_HELPER_INITIALIZED__;
  delete w.__generateAccessibilityTree;
  w.__claudeElementMap = {};
  w.__claudeRefCounter = 0;

  let listener: MessageListener | null = null;
  const chromeStub = {
    runtime: {
      onMessage: {
        addListener: (fn: MessageListener) => {
          listener = fn;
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
    helperSource,
  ) as (...args: any[]) => void;
  fn(window, document, Node, Element, CSSStub, chromeStub, performance);

  if (!listener) throw new Error('helper did not register a message listener');
  return listener;
}

beforeEach(() => {
  document.documentElement.innerHTML = '<head></head><body></body>';
  vi.restoreAllMocks();
});

describe('accessibility helper collectVariables fallback', () => {
  it('uses a custom overlay instead of window.prompt and returns entered values', async () => {
    const listener = loadHelper();
    const promptSpy = vi.fn(() => 'native');
    vi.stubGlobal('prompt', promptSpy);
    const sendResponse = vi.fn();

    const handled = listener(
      {
        action: 'collectVariables',
        useOverlay: false,
        variables: [{ key: 'env', label: 'Environment', default: 'staging' }],
      },
      {},
      sendResponse,
    );

    expect(handled).toBe(true);
    expect(promptSpy).not.toHaveBeenCalled();

    const host = document.getElementById('__rr_var_prompt_overlay__');
    expect(host).not.toBeNull();
    const dialog = host!.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.textContent).toContain('Environment');

    const input = host!.querySelector<HTMLInputElement>('input')!;
    expect(input.value).toBe('staging');
    input.value = 'production';
    host!
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: true,
        values: { env: 'production' },
      });
    });
    expect(document.getElementById('__rr_var_prompt_overlay__')).toBeNull();
    expect(promptSpy).not.toHaveBeenCalled();
  });

  it('keeps the default and continues to the next variable when cancelled', async () => {
    const listener = loadHelper();
    const sendResponse = vi.fn();

    listener(
      {
        action: 'collectVariables',
        useOverlay: false,
        variables: [
          { key: 'first', label: 'First', default: 'one' },
          { key: 'second', label: 'Second', default: 'two' },
        ],
      },
      {},
      sendResponse,
    );

    let host = document.getElementById('__rr_var_prompt_overlay__')!;
    host.querySelector<HTMLButtonElement>('button[type="button"]')!.click();

    await vi.waitFor(() => {
      const next = document.getElementById('__rr_var_prompt_overlay__');
      expect(next).not.toBeNull();
      expect(next?.querySelector('[role="dialog"]')?.textContent).toContain('Second');
    });

    host = document.getElementById('__rr_var_prompt_overlay__')!;
    const input = host.querySelector<HTMLInputElement>('input')!;
    input.value = 'changed';
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await vi.waitFor(() => {
      expect(sendResponse).toHaveBeenCalledWith({
        success: true,
        values: { first: 'one', second: 'changed' },
      });
    });
  });
});
