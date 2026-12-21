// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '@/common/constants';
import packageJson from '../package.json';

const manifestVersion = packageJson.version;

type Store = Map<string, unknown>;

function event() {
  return { addListener: vi.fn(), removeListener: vi.fn() };
}

function installChrome(seed: Record<string, unknown> = {}): { store: Store } {
  const store: Store = new Map(Object.entries(seed));
  const get = vi.fn(async (keys?: unknown) => {
    if (keys === undefined || keys === null) return Object.fromEntries(store);
    const list =
      typeof keys === 'string'
        ? [keys]
        : Array.isArray(keys)
          ? keys.map(String)
          : Object.keys(keys as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const key of list) if (store.has(key)) out[key] = store.get(key);
    return out;
  });
  const set = vi.fn(async (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) store.set(key, value);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
  });

  (globalThis as unknown as { chrome: any }).chrome = {
    runtime: {
      id: 'test-extension-id',
      getManifest: () => ({ version: manifestVersion }),
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage: vi.fn().mockResolvedValue(undefined),
      onMessage: event(),
    },
    storage: {
      local: { get, set, remove },
      onChanged: event(),
    },
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: 1 }),
      update: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue(undefined),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      onRemoved: event(),
      onActivated: event(),
      onUpdated: event(),
      onCreated: event(),
    },
    scripting: {
      getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
      registerContentScripts: vi.fn().mockResolvedValue(undefined),
      unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
      executeScript: vi.fn().mockResolvedValue([]),
    },
    webNavigation: {
      onCommitted: event(),
      onDOMContentLoaded: event(),
      onCompleted: event(),
      onBeforeNavigate: event(),
    },
    webRequest: {
      onBeforeRequest: event(),
      onCompleted: event(),
      onErrorOccurred: event(),
    },
    notifications: {
      onClicked: event(),
      onButtonClicked: event(),
      onClosed: event(),
      create: vi.fn().mockResolvedValue('n1'),
      clear: vi.fn().mockResolvedValue(true),
    },
    downloads: {
      onCreated: event(),
      onChanged: event(),
      cancel: vi.fn().mockResolvedValue(undefined),
      erase: vi.fn().mockResolvedValue(undefined),
      search: vi.fn().mockResolvedValue([]),
    },
    debugger: {
      attach: vi.fn().mockResolvedValue(undefined),
      detach: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn().mockResolvedValue({}),
      onEvent: event(),
      onDetach: event(),
    },
  };
  return { store };
}

const storedScript = {
  id: 'keep-me',
  name: 'Keep me',
  enabled: false,
  order: 100,
  runAt: 'document_idle',
  matchType: 'manual',
  matchValue: '',
  code: 'void 0;',
};

afterEach(() => {
  vi.resetModules();
});

describe('user scripts initialization race', () => {
  it('loads stored scripts before the first API mutation instead of wiping them', async () => {
    const { store } = installChrome({ [STORAGE_KEYS.USER_SCRIPTS]: [storedScript] });
    const userscripts = await import('../entrypoints/background/userscripts');

    // No explicit initUserScripts(): the MCP entry point must gate on init.
    const listed = await userscripts.callUserScriptsApi({ type: 'us_list' });
    expect(listed.success).toBe(true);
    expect(listed.scripts.some((script: any) => script.id === 'keep-me')).toBe(true);

    // Deleting an unknown id must not persist an empty list over real data.
    await expect(
      userscripts.callUserScriptsApi({ type: 'us_delete', id: 'missing' }),
    ).rejects.toThrow(/脚本不存在/);
    const persisted = store.get(STORAGE_KEYS.USER_SCRIPTS) as any[];
    expect(Array.isArray(persisted)).toBe(true);
    expect(persisted.some((script) => script.id === 'keep-me')).toBe(true);
  });

  it('reports delete of an existing script and not-found on a second delete', async () => {
    const { store } = installChrome({ [STORAGE_KEYS.USER_SCRIPTS]: [storedScript] });
    const userscripts = await import('../entrypoints/background/userscripts');

    const deleted = await userscripts.callUserScriptsApi({ type: 'us_delete', id: 'keep-me' });
    expect(deleted.success).toBe(true);
    const persisted = store.get(STORAGE_KEYS.USER_SCRIPTS) as any[];
    expect(persisted.some((script) => script.id === 'keep-me')).toBe(false);
    await expect(
      userscripts.callUserScriptsApi({ type: 'us_delete', id: 'keep-me' }),
    ).rejects.toThrow(/脚本不存在/);
  });

  it('preserves userscript metadata on create and update', async () => {
    installChrome({ [STORAGE_KEYS.USER_SCRIPTS]: [] });
    const userscripts = await import('../entrypoints/background/userscripts');
    await userscripts.callUserScriptsApi({ type: 'us_list' });

    const created = await userscripts.callUserScriptsApi({
      type: 'us_save',
      script: {
        name: 'meta',
        code: 'void 0;',
        matchType: 'manual',
        namespace: 'ns',
        version: '1.2.3',
        description: 'demo',
        author: 'author',
        homepage: 'https://home.example/',
        includes: ['https://i.example/*'],
        excludes: ['https://e.example/*'],
        grants: ['GM_setValue'],
        connects: ['api.example'],
        requires: ['https://r.example/x.js'],
        allFrames: true,
      },
    });
    const id = created.script.id;
    expect(created.script.namespace).toBe('ns');
    expect(created.script.grants).toEqual(['GM_setValue']);
    expect(created.script.allFrames).toBe(true);

    const updated = await userscripts.callUserScriptsApi({
      type: 'us_save',
      id,
      script: {
        ...created.script,
        name: 'renamed',
        code: 'void 1;',
        matchType: 'manual',
        matchValue: '',
      },
    });
    expect(updated.script.grants).toEqual(['GM_setValue']);
    expect(updated.script.connects).toEqual(['api.example']);
    expect(updated.script.includes).toEqual(['https://i.example/*']);
    expect(updated.script.requires).toEqual(['https://r.example/x.js']);
  });
});
