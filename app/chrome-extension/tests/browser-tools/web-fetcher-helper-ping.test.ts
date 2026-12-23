// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const helperSource = readFileSync(
  path.join(testDir, '../../inject-scripts/web-fetcher-helper.js'),
  'utf8',
);

describe('web-fetcher-helper message listener', () => {
  let listener: ((request: any, sender: any, sendResponse: (value: any) => void) => any) | null;

  beforeEach(() => {
    listener = null;
    delete (window as any).__WEB_FETCHER_HELPER_INITIALIZED__;
    const chromeStub = {
      runtime: {
        onMessage: {
          addListener: vi.fn((fn: any) => {
            listener = fn;
          }),
        },
      },
    };
    const fn = new Function(
      'window',
      'document',
      'Element',
      'HTMLElement',
      'Node',
      'XMLSerializer',
      'DOMParser',
      'chrome',
      helperSource,
    ) as (...args: any[]) => void;
    fn(window, document, Element, HTMLElement, Node, XMLSerializer, DOMParser, chromeStub);
  });

  it('responds to both ping variants', () => {
    for (const action of ['chrome_web_fetcher_ping', 'search_tabs_content_ping']) {
      const sendResponse = vi.fn();
      const result = listener!({ action }, {}, sendResponse);
      expect(sendResponse).toHaveBeenCalledWith({ status: 'pong' });
      expect(result).toBe(false);
    }
  });

  it('returns false for unknown actions so the message channel closes', () => {
    const sendResponse = vi.fn();
    const result = listener!({ action: 'chrome_get_web_content_ping' }, {}, sendResponse);
    expect(sendResponse).not.toHaveBeenCalled();
    expect(result).toBe(false);
  });
});
