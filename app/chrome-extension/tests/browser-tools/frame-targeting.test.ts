// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const cdp = vi.hoisted(() => ({
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  withSession: vi.fn(async <T>(_tabId: number, _owner: string, fn: () => Promise<T>) => fn()),
  hasOwner: vi.fn(() => false),
  sendCommand: vi.fn(async () => ({})),
}));

vi.mock('@/utils/cdp-session-manager', () => ({ cdpSessionManager: cdp }));
vi.mock('../../entrypoints/background/native-host', () => ({
  callNativeFileOperation: vi.fn(async () => ({ success: false })),
}));

import { javascriptTool } from '../../entrypoints/background/tools/browser/javascript';
import { hoverTool } from '../../entrypoints/background/tools/browser/hover';
import { fileUploadTool } from '../../entrypoints/background/tools/browser/file-upload';

let chromeMock: any;

function json(result: any): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  cdp.sendCommand.mockClear();
  chromeMock = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: true,
        url: 'https://example.com/',
      })),
      query: vi.fn(async () => [{ id: 5, windowId: 1, active: true, url: 'https://example.com/' }]),
    },
    scripting: { executeScript: vi.fn() },
    storage: {
      local: { get: vi.fn(async () => ({})), set: vi.fn(), remove: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: { id: 'test-extension-id' },
  };
  (globalThis as any).chrome = chromeMock;
  document.body.innerHTML = '';
});

describe('chrome_javascript frameId routing', () => {
  it('targets the requested frame via chrome.scripting.executeScript', async () => {
    chromeMock.scripting.executeScript.mockResolvedValue([
      { result: { ok: true, value: { answer: 42 } } },
    ]);

    const result = await javascriptTool.execute({
      code: 'return { answer: 42 };',
      tabId: 5,
      frameId: 9,
    });
    expect(result.isError).toBe(false);
    const payload = json(result);
    expect(payload.success).toBe(true);
    expect(payload.frameId).toBe(9);
    expect(payload.engine).toBe('scripting');
    expect(payload.result).toContain('42');
    expect(cdp.sendCommand).not.toHaveBeenCalled();

    const injection = chromeMock.scripting.executeScript.mock.calls[0][0];
    expect(injection.target).toEqual({ tabId: 5, frameIds: [9] });
    expect(typeof injection.func).toBe('function');
    expect(injection.args).toEqual(['return { answer: 42 };']);
  });

  it('rejects an invalid frameId', async () => {
    const result = await javascriptTool.execute({ code: 'return 1', tabId: 5, frameId: -2 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/frameId/);
    expect(chromeMock.scripting.executeScript).not.toHaveBeenCalled();
  });
});

describe('chrome_hover frameId routing', () => {
  it('dispatches hover events inside the target frame', async () => {
    document.body.innerHTML = '<button id="target">Hover me</button>';
    const button = document.getElementById('target') as HTMLElement;
    button.getBoundingClientRect = () =>
      ({
        left: 10,
        top: 20,
        width: 40,
        height: 20,
        right: 50,
        bottom: 40,
        x: 10,
        y: 20,
        toJSON() {},
      }) as DOMRect;
    const onOver = vi.fn();
    button.addEventListener('mouseover', onOver);

    chromeMock.scripting.executeScript.mockImplementation(async (injection: any) => {
      const result = await injection.func(...(injection.args || []));
      return [{ result }];
    });

    const result = await hoverTool.execute({ selector: '#target', tabId: 5, frameId: 9 });
    expect(result.isError).toBe(false);
    const payload = json(result);
    expect(payload.success).toBe(true);
    expect(payload.frameId).toBe(9);
    expect(payload.transport).toBe('dom-frame');
    expect(payload.x).toBe(30);
    expect(payload.y).toBe(30);
    expect(onOver).toHaveBeenCalledTimes(1);
    expect(cdp.sendCommand).not.toHaveBeenCalled();

    const injection = chromeMock.scripting.executeScript.mock.calls[0][0];
    expect(injection.target).toEqual({ tabId: 5, frameIds: [9] });
    expect(injection.world).toBe('MAIN');
  });

  it('reports a frame-local missing element as an error', async () => {
    chromeMock.scripting.executeScript.mockImplementation(async (injection: any) => {
      const result = await injection.func(...(injection.args || []));
      return [{ result }];
    });
    const result = await hoverTool.execute({ selector: '#missing', tabId: 5, frameId: 9 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/Element not found/);
  });
});

describe('chrome_upload_file frameId routing', () => {
  it('uploads into a file input inside the target frame', async () => {
    chromeMock.scripting.executeScript.mockResolvedValue([
      { result: { count: 1, names: ['note.txt'] } },
    ]);

    const result = await fileUploadTool.execute({
      selector: 'input[type=file]',
      base64Data: Buffer.from('hello').toString('base64'),
      fileName: 'note.txt',
      tabId: 5,
      frameId: 11,
    });
    expect(result.isError).toBe(false);
    const payload = json(result);
    expect(payload.success).toBe(true);
    expect(payload.frameId).toBe(11);
    expect(payload.fileCount).toBe(1);
    expect(payload.files).toEqual(['note.txt']);
    expect(cdp.withSession).not.toHaveBeenCalled();

    const injection = chromeMock.scripting.executeScript.mock.calls[0][0];
    expect(injection.target).toEqual({ tabId: 5, frameIds: [11] });
    expect(injection.world).toBe('MAIN');
    expect(injection.args[0]).toBe('input[type=file]');
    expect(injection.args[1]).toEqual([
      { name: 'note.txt', base64: Buffer.from('hello').toString('base64') },
    ]);
  });

  it('rejects an invalid frameId', async () => {
    const result = await fileUploadTool.execute({
      selector: 'input[type=file]',
      base64Data: 'aGVsbG8=',
      tabId: 5,
      frameId: 'x' as any,
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/frameId/);
  });
});
