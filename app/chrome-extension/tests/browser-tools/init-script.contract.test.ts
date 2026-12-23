// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(async (_tabId: number, _method: string, _params?: any): Promise<any> => ({})),
  attach: vi.fn(async () => undefined),
  detach: vi.fn(async () => undefined),
  tabRemovedListener: null as null | ((tabId: number) => void),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: mocks.attach,
    detach: mocks.detach,
    sendCommand: mocks.sendCommand,
  },
}));

import { initScriptTool } from '../../entrypoints/background/tools/browser/init-script';

let identifierSeq = 0;

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

function callsFor(method: string, tabId: number): any[] {
  return mocks.sendCommand.mock.calls
    .filter(([id, name]) => id === tabId && name === method)
    .map(([, , params]) => params);
}

function callParams(method: string, tabId: number): any {
  return callsFor(method, tabId).at(-1);
}

beforeEach(() => {
  identifierSeq = 0;
  mocks.attach.mockClear();
  mocks.detach.mockClear();
  mocks.sendCommand.mockReset();
  mocks.sendCommand.mockImplementation(async (_tabId, method) => {
    if (method === 'Page.addScriptToEvaluateOnNewDocument') {
      identifierSeq += 1;
      return { identifier: `script-${identifierSeq}` };
    }
    return {};
  });

  (globalThis as any).chrome = {
    tabs: {
      onRemoved: {
        addListener: vi.fn((fn: any) => {
          mocks.tabRemovedListener = fn;
        }),
      },
    },
  };
});

describe('chrome_init_script validation', () => {
  it('rejects an unknown action', async () => {
    const res = await initScriptTool.execute({ action: 'bogus' as any, tabId: 1 });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/action must be one of/);
  });

  it('requires a non-empty script', async () => {
    const res = await initScriptTool.execute({ action: 'add', tabId: 201, script: '   ' });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/script is required/);
    expect(mocks.attach).not.toHaveBeenCalled();
  });
});

describe('chrome_init_script lifecycle', () => {
  it('attaches and enables Page once, registers the script, and caps the preview', async () => {
    const longScript = `window.__x = '${'a'.repeat(300)}';`;
    const first = body(
      await initScriptTool.execute({ action: 'add', tabId: 202, script: longScript }),
    );

    expect(first.success).toBe(true);
    expect(first.script.id).toMatch(/^init_/);
    expect(first.script.sourceLength).toBe(longScript.length);
    expect(first.script.sourcePreview).toHaveLength(200);
    expect(first.script.source).toBeUndefined();
    expect(first.script.identifier).toBeUndefined();
    expect(first.total).toBe(1);
    expect(first.note).toMatch(/next navigation/);

    expect(mocks.attach).toHaveBeenCalledTimes(1);
    expect(mocks.attach).toHaveBeenCalledWith(202, 'init-script');
    expect(callsFor('Page.enable', 202)).toHaveLength(1);
    expect(callParams('Page.addScriptToEvaluateOnNewDocument', 202)).toEqual({
      source: longScript,
    });

    await initScriptTool.execute({ action: 'add', tabId: 202, script: 'console.log(1)' });
    expect(mocks.attach).toHaveBeenCalledTimes(1);
    expect(callsFor('Page.enable', 202)).toHaveLength(1);
  });

  it('fails when CDP does not return an identifier', async () => {
    mocks.sendCommand.mockImplementation(async (_tabId, method) =>
      method === 'Page.addScriptToEvaluateOnNewDocument' ? {} : {},
    );
    const res = await initScriptTool.execute({ action: 'add', tabId: 203, script: '1' });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/did not return a script identifier/);
  });

  it('removes by id, calls CDP, and detaches after the last script', async () => {
    const added = body(
      await initScriptTool.execute({ action: 'add', tabId: 204, script: 'void 0' }),
    );
    const id = added.script.id;

    const missing = await initScriptTool.execute({ action: 'remove', tabId: 204, id: 'nope' });
    expect(missing.isError).toBe(true);
    expect((missing.content[0] as any).text).toMatch(/not found/);

    const removed = body(await initScriptTool.execute({ action: 'remove', tabId: 204, id }));
    expect(removed).toMatchObject({ success: true, removed: id, remaining: 0 });
    expect(callParams('Page.removeScriptToEvaluateOnNewDocument', 204)).toEqual({
      identifier: 'script-1',
    });
    expect(mocks.detach).toHaveBeenCalledWith(204, 'init-script');
  });

  it('keeps the session when other scripts remain', async () => {
    const a = body(await initScriptTool.execute({ action: 'add', tabId: 205, script: 'a' }));
    await initScriptTool.execute({ action: 'add', tabId: 205, script: 'b' });
    await initScriptTool.execute({ action: 'remove', tabId: 205, id: a.script.id });

    expect(mocks.detach).not.toHaveBeenCalledWith(205, 'init-script');
    const listed = body(await initScriptTool.execute({ action: 'list', tabId: 205 }));
    expect(listed.scripts).toHaveLength(1);
  });

  it('lists a tab with no scripts', async () => {
    const res = await initScriptTool.execute({ action: 'list', tabId: 999999 });
    expect(body(res).scripts).toEqual([]);
  });

  it('drops scripts for a closed tab', async () => {
    await initScriptTool.execute({ action: 'add', tabId: 207, script: 'a' });
    mocks.tabRemovedListener?.(207);
    const listed = body(await initScriptTool.execute({ action: 'list', tabId: 207 }));
    expect(listed.scripts).toEqual([]);
  });

  it('reports attach failures without throwing', async () => {
    mocks.attach.mockRejectedValueOnce(new Error('debugger busy'));
    const res = await initScriptTool.execute({ action: 'add', tabId: 208, script: 'a' });
    expect(res.isError).toBe(true);
    expect((res.content[0] as any).text).toMatch(/Init script failed: debugger busy/);
  });
});

describe('chrome_init_script world and runImmediately', () => {
  it('maps ISOLATED to a named isolated world while MAIN omits worldName', async () => {
    const isolated = body(
      await initScriptTool.execute({
        action: 'add',
        tabId: 301,
        script: 'window.__iso = 1;',
        world: 'ISOLATED',
      }),
    );
    expect(isolated.script.world).toBe('ISOLATED');
    expect(isolated.script.runImmediately).toBe(false);
    expect(callParams('Page.addScriptToEvaluateOnNewDocument', 301)).toEqual({
      source: 'window.__iso = 1;',
      worldName: 'chromabridge-isolated',
    });

    const main = body(
      await initScriptTool.execute({
        action: 'add',
        tabId: 302,
        script: 'window.__main = 1;',
        world: 'MAIN',
        runImmediately: true,
      }),
    );
    expect(main.script.world).toBe('MAIN');
    expect(main.script.runImmediately).toBe(true);
    expect(callParams('Page.addScriptToEvaluateOnNewDocument', 302)).toEqual({
      source: 'window.__main = 1;',
      runImmediately: true,
    });
  });

  it('rejects invalid world and runImmediately values', async () => {
    const badWorld = await initScriptTool.execute({
      action: 'add',
      tabId: 303,
      script: '1',
      world: 'OTHER' as any,
    });
    expect(badWorld.isError).toBe(true);
    expect((badWorld.content[0] as any).text).toMatch(/world must be one of/);

    const badRun = await initScriptTool.execute({
      action: 'add',
      tabId: 303,
      script: '1',
      runImmediately: 'yes' as any,
    });
    expect(badRun.isError).toBe(true);
    expect((badRun.content[0] as any).text).toMatch(/runImmediately must be a boolean/);
  });
});
