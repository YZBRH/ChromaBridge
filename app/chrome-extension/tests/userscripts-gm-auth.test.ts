// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGmShimCode } from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';
import packageJson from '../package.json';

const manifestVersion = packageJson.version;

type Store = Map<string, unknown>;
type Listener = (message: any, sender: any, sendResponse: (response?: any) => void) => any;

function event(capture?: Listener[]) {
  return {
    addListener: vi.fn((fn: Listener) => {
      capture?.push(fn);
    }),
    removeListener: vi.fn(),
  };
}

interface HarnessOptions {
  seed?: Record<string, unknown>;
  userScripts?: any;
  deferStorage?: boolean;
}

function installChrome(options: HarnessOptions = {}): { store: Store; chrome: any; state: any } {
  const store: Store = new Map(Object.entries(options.seed ?? {}));
  const sessionStore: Store = new Map();
  const messageListeners: Listener[] = [];
  const webRequestListeners: Listener[] = [];
  const state: any = {
    allTabs: [] as any[],
    activeTabs: [] as any[],
    tabsById: new Map<number, any>(),
    registrations: [] as any[],
    sessionRules: [] as any[],
    failGets: false,
    failSets: false,
    releaseStorage: () => undefined,
    messageListeners,
    sessionStore,
    webRequestListeners,
    buttonListeners: [] as Listener[],
    tabRemovedListeners: [] as Listener[],
  };
  let gateResolve: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    gateResolve = resolve;
  });
  state.releaseStorage = () => gateResolve();

  const read = async (keys?: unknown) => {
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
  };
  const get = vi.fn(async (keys?: unknown) => {
    if (state.failGets) throw new Error('storage unavailable');
    if (options.deferStorage) await gate;
    return read(keys);
  });
  const set = vi.fn(async (values: Record<string, unknown>) => {
    if (state.failSets) throw new Error('QUOTA_BYTES quota exceeded');
    for (const [key, value] of Object.entries(values)) store.set(key, value);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
  });

  const readSession = async (keys?: unknown) => {
    const source = Object.fromEntries(sessionStore);
    if (keys === undefined || keys === null) return source;
    const list =
      typeof keys === 'string'
        ? [keys]
        : Array.isArray(keys)
          ? keys.map(String)
          : Object.keys(keys as Record<string, unknown>);
    const out: Record<string, unknown> = {};
    for (const key of list) if (sessionStore.has(key)) out[key] = sessionStore.get(key);
    return out;
  };
  const session = {
    get: vi.fn(readSession),
    set: vi.fn(async (values: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(values)) sessionStore.set(key, value);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) sessionStore.delete(key);
    }),
  };

  const chrome: any = {
    runtime: {
      id: 'test-extension-id',
      getManifest: () => ({ version: manifestVersion }),
      getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
      sendMessage: vi.fn().mockResolvedValue(undefined),
      onMessage: event(messageListeners),
    },
    storage: {
      local: { get, set, remove },
      session,
      onChanged: event(),
    },
    tabs: {
      query: vi.fn(async (query?: any) => (query?.active ? state.activeTabs : state.allTabs)),
      get: vi.fn(async (id: number) => state.tabsById.get(id) ?? null),
      create: vi.fn().mockResolvedValue({ id: 5 }),
      update: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue(undefined),
      sendMessage: vi.fn().mockResolvedValue({ ok: true }),
      onRemoved: event(state.tabRemovedListeners),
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
      onBeforeRequest: event(webRequestListeners),
      onCompleted: event(),
      onErrorOccurred: event(),
    },
    notifications: {
      onClicked: event(),
      onButtonClicked: event(state.buttonListeners),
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
      download: vi.fn().mockResolvedValue(1),
    },
    debugger: {
      attach: vi.fn().mockResolvedValue(undefined),
      detach: vi.fn().mockResolvedValue(undefined),
      sendCommand: vi.fn().mockResolvedValue({}),
      onEvent: event(),
      onDetach: event(),
    },
    cookies: {
      getAll: vi.fn().mockResolvedValue([]),
      set: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue({}),
    },
    declarativeNetRequest: {
      getSessionRules: vi.fn(async () => state.sessionRules),
      updateSessionRules: vi.fn(async (update: any) => {
        if (Array.isArray(update?.removeRuleIds)) {
          const remove = new Set(update.removeRuleIds);
          state.sessionRules = state.sessionRules.filter((rule: any) => !remove.has(rule.id));
        }
        if (Array.isArray(update?.addRules)) {
          state.sessionRules = [...state.sessionRules, ...update.addRules];
        }
      }),
    },
  };
  if (options.userScripts) chrome.userScripts = options.userScripts;
  (globalThis as unknown as { chrome: any }).chrome = chrome;
  return { store, chrome, state };
}

const BRIDGE_TOKEN = 'test-token';

function storedScript(partial: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 's1',
    name: 's1',
    enabled: true,
    order: 10,
    runAt: 'document_idle',
    matchType: 'pattern',
    matchValue: 'https://a.test/*',
    code: 'void 0;',
    ...partial,
  };
}

function sender(url: string, tabId = 1, frameId = 0): any {
  return { url, frameId, tab: { id: tabId, url, index: 0, active: true, windowId: 1 } };
}

function extensionSender(): any {
  return { url: 'chrome-extension://test-extension-id/sidepanel.html', frameId: 0 };
}

async function loadModule() {
  const userscripts = await import('../entrypoints/background/userscripts');
  await userscripts.initUserScripts();
  return userscripts;
}

function dispatch(chrome: any, message: any, from: any): Promise<any> {
  // Use the most recently registered listener so a simulated worker restart
  // (vi.resetModules + re-import) talks to the fresh module.
  const calls = chrome.runtime.onMessage.addListener.mock.calls;
  const listener = calls[calls.length - 1]?.[0] as Listener;
  if (!listener) throw new Error('runtime.onMessage listener not registered');
  return new Promise((resolve) => {
    const result = listener(message, from, (response?: any) => resolve(response));
    if (result !== true) resolve(undefined);
  });
}

const rpc = (op: string, args: any = {}, extra: Record<string, unknown> = {}) => ({
  type: 'us_gm_rpc',
  token: BRIDGE_TOKEN,
  scriptId: 's1',
  clientId: 'c1',
  instanceId: 'i1',
  op,
  args,
  ...extra,
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.resetModules();
});

describe('GM bridge authorization', () => {
  it('rejects an unknown bridge token', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const response = await dispatch(
      chrome,
      rpc('ping', {}, { token: 'wrong' }),
      sender('https://a.test/x'),
    );
    expect(response.ok).toBe(false);
    expect(response.error).toMatch(/token/);
    // The rejection must not echo the expected bridge token.
    expect(String(response.error)).not.toContain(BRIDGE_TOKEN);
  });

  it('denies a sender URL that does not match the script', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const response = await dispatch(chrome, rpc('ping'), sender('https://evil.test/'));
    expect(response.ok).toBe(false);
    expect(response.error).toMatch(/未在此页面授权/);
  });

  it('denies an op whose canonical @grant was not declared', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_getValue'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const response = await dispatch(
      chrome,
      rpc('storage.set', { key: 'k', value: 1 }),
      sender('https://a.test/x'),
    );
    expect(response.ok).toBe(false);
    expect(response.error).toMatch(/@grant GM_setValue/);
  });

  it('allows a granted op from a matching origin', async () => {
    const { chrome, store } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM.download', 'GM_setValue'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const response = await dispatch(
      chrome,
      rpc('storage.set', { key: 'k', value: 7 }),
      sender('https://a.test/x'),
    );
    expect(response.ok).toBe(true);
    expect((store.get('us-gm-store:s1') as any).k).toBe(7);
  });

  it('authorizes a short-lived manual run on a non-matching page', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({
            matchType: 'manual',
            matchValue: '',
            grants: ['GM_setValue'],
          }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.tabsById.set(1, { id: 1, url: 'https://manual.test/', index: 0, active: true });
    const userscripts = await loadModule();
    await userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 });

    const allowed = await dispatch(
      chrome,
      rpc('storage.set', { key: 'manual', value: true }),
      sender('https://manual.test/', 1, 0),
    );
    expect(allowed.ok).toBe(true);

    // Only the authorized frame is covered, not every frame of the tab.
    const denied = await dispatch(chrome, rpc('ping'), sender('https://manual.test/', 1, 3));
    expect(denied.ok).toBe(false);
  });

  it('blocks a manual Run of a disabled script', async () => {
    installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ enabled: false, matchType: 'manual' })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    const userscripts = await loadModule();
    await expect(
      userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 }),
    ).rejects.toThrow(/已停用/);
  });
});

describe('manual-run grant durability', () => {
  it('survives a simulated service-worker restart', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({ matchType: 'manual', matchValue: '', grants: ['GM_setValue'] }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.tabsById.set(1, { id: 1, url: 'https://manual.test/', index: 0, active: true });
    const userscripts = await loadModule();
    await userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 });
    expect(Array.isArray(state.sessionStore.get('us-manual-run-auth'))).toBe(true);

    // New worker instance, same session storage.
    vi.resetModules();
    await loadModule();
    const allowed = await dispatch(
      chrome,
      rpc('storage.set', { key: 'after-restart', value: true }),
      sender('https://manual.test/', 1, 0),
    );
    expect(allowed.ok).toBe(true);
  });

  it('grants every injected frame for an allFrames manual run', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({
            matchType: 'manual',
            matchValue: '',
            allFrames: true,
            grants: ['GM_setValue'],
          }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.tabsById.set(1, { id: 1, url: 'https://manual.test/', index: 0, active: true });
    const userscripts = await loadModule();
    await userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 });

    const top = await dispatch(
      chrome,
      rpc('storage.set', { key: 'top', value: 1 }),
      sender('https://manual.test/', 1, 0),
    );
    expect(top.ok).toBe(true);
    const iframe = await dispatch(
      chrome,
      rpc('storage.set', { key: 'frame', value: 2 }),
      sender('https://frame.test/', 1, 5),
    );
    expect(iframe.ok).toBe(true);
  });

  it('expires grants after the TTL', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({ matchType: 'manual', matchValue: '', grants: ['GM_setValue'] }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.tabsById.set(1, { id: 1, url: 'https://manual.test/', index: 0, active: true });
    const userscripts = await loadModule();
    await userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 });

    const realNow = Date.now;
    const spy = vi.spyOn(Date, 'now').mockReturnValue(realNow() + 6 * 60 * 1000);
    try {
      const denied = await dispatch(
        chrome,
        rpc('storage.set', { key: 'late', value: 1 }),
        sender('https://manual.test/', 1, 0),
      );
      expect(denied.ok).toBe(false);
      expect(denied.error).toMatch(/未在此页面授权/);
    } finally {
      spy.mockRestore();
    }
  });

  it('clears grants when the tab closes', async () => {
    const { chrome: _chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({ matchType: 'manual', matchValue: '', grants: ['GM_setValue'] }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.tabsById.set(1, { id: 1, url: 'https://manual.test/', index: 0, active: true });
    const userscripts = await loadModule();
    await userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 });

    state.tabRemovedListeners[0](1);
    await flush();
    await flush();
    expect((state.sessionStore.get('us-manual-run-auth') as any[]) ?? []).toHaveLength(0);
  });
});

describe('GM bridge backend hardening', () => {
  it('constrains GM_cookie to the sender origin or @connect', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_cookie'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();

    const noScope = await dispatch(chrome, rpc('cookie.list', {}), sender('https://a.test/'));
    expect(noScope.ok).toBe(false);
    expect(noScope.error).toMatch(/url 或 domain/);

    const foreign = await dispatch(
      chrome,
      rpc('cookie.list', { url: 'https://other.test/' }),
      sender('https://a.test/'),
    );
    expect(foreign.ok).toBe(false);
    expect(foreign.error).toMatch(/同源/);

    const sameOrigin = await dispatch(
      chrome,
      rpc('cookie.list', { url: 'https://a.test/path' }),
      sender('https://a.test/'),
    );
    expect(sameOrigin.ok).toBe(true);
    expect(chrome.cookies.getAll).toHaveBeenCalled();
  });

  it('drops a value-change broadcast for tabs that do not match', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_setValue'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.allTabs = [
      { id: 1, url: 'https://a.test/x', active: true },
      { id: 2, url: 'https://b.test/', active: false },
    ];
    await loadModule();
    await dispatch(
      chrome,
      rpc('storage.set', { key: 'k', value: 1 }),
      sender('https://a.test/x', 1, 0),
    );
    await flush();
    const calls = chrome.tabs.sendMessage.mock.calls;
    expect(calls.some((call: any[]) => call[0] === 1)).toBe(true);
    expect(calls.some((call: any[]) => call[0] === 2)).toBe(false);
  });

  it('verifies ownership when clearing a notification', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_notification'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const created = await dispatch(
      chrome,
      rpc('notification.create', { requestId: 'n1', title: 't', text: 'x' }),
      sender('https://a.test/'),
    );
    expect(created.ok).toBe(true);
    const id = created.value.id;

    const otherInstance = await dispatch(
      chrome,
      rpc('notification.clear', { id }, { instanceId: 'i2' }),
      sender('https://a.test/'),
    );
    expect(otherInstance.value).toBe(false);

    const owner = await dispatch(
      chrome,
      rpc('notification.clear', { id }),
      sender('https://a.test/'),
    );
    expect(owner.value).toBe(true);
  });

  it('verifies ownership when closing a GM_openInTab tab', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_openInTab'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    await dispatch(
      chrome,
      rpc('openInTab', { requestId: 'o1', url: 'https://x.test/' }),
      sender('https://a.test/'),
    );
    const otherInstance = await dispatch(
      chrome,
      rpc('openInTab.close', { requestId: 'o1' }, { instanceId: 'i2' }),
      sender('https://a.test/'),
    );
    expect(otherInstance.value).toBe(false);

    const owner = await dispatch(
      chrome,
      rpc('openInTab.close', { requestId: 'o1' }),
      sender('https://a.test/'),
    );
    expect(owner.value).toBe(true);
    expect(chrome.tabs.remove).toHaveBeenCalledWith(5);
  });
});

describe('message origin restrictions', () => {
  it('rejects management mutations from content scripts', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const response = await dispatch(
      chrome,
      { type: 'us_save', script: { name: 'x', code: '1;', matchType: 'manual' } },
      sender('https://a.test/'),
    );
    expect(response.success).toBe(false);
    expect(response.error).toMatch(/内容脚本/);

    const allowed = await dispatch(chrome, { type: 'us_list' }, extensionSender());
    expect(allowed.success).toBe(true);
  });
});

describe('GM menu dispatch', () => {
  it('reports no-handler when no open tab matches the script', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_registerMenuCommand'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.allTabs = [{ id: 2, url: 'https://b.test/', active: true }];
    state.activeTabs = state.allTabs;
    state.tabsById.set(2, state.allTabs[0]);
    const userscripts = await loadModule();

    const implicit = await userscripts.callUserScriptsApi({
      type: 'us_gm_command',
      scriptId: 's1',
      commandId: 'm1',
    });
    expect(implicit).toMatchObject({ success: false, error: 'no-handler' });

    const explicit = await userscripts.callUserScriptsApi({
      type: 'us_gm_command',
      scriptId: 's1',
      commandId: 'm1',
      tabId: 2,
    });
    expect(explicit).toMatchObject({ success: false, error: 'no-handler' });
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });
});

describe('backend downgrade', () => {
  it('stays on the debugger backend and unregisters native scripts when execute is missing', async () => {
    const unregister = vi.fn().mockResolvedValue(undefined);
    const userScripts = {
      getScripts: vi.fn().mockResolvedValue([{ id: 'cmp-us-old' }]),
      register: vi.fn().mockResolvedValue(undefined),
      unregister,
    };
    installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
      userScripts,
    });
    const userscripts = await loadModule();
    const status = await userscripts.callUserScriptsApi({ type: 'us_status' });
    expect(status.status.backend).toBe('debugger');
    expect(unregister).toHaveBeenCalledWith({ ids: ['cmp-us-old'] });
    expect(userScripts.register).not.toHaveBeenCalled();
  });

  it('unregisters native scripts when execute fails at run time', async () => {
    const state: { registrations: any[] } = { registrations: [] };
    const unregister = vi.fn().mockResolvedValue(undefined);
    const userScripts = {
      getScripts: vi.fn(async () => state.registrations),
      register: vi.fn().mockResolvedValue(undefined),
      unregister,
      execute: vi.fn(async () => {
        throw new Error('execute exploded');
      }),
    };
    const { chrome, state: harness } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
      userScripts,
    });
    harness.tabsById.set(1, { id: 1, url: 'https://a.test/x', index: 0, active: true });
    const userscripts = await loadModule();
    state.registrations = [{ id: 'cmp-us-s1' }];

    await userscripts.callUserScriptsApi({ type: 'us_run', id: 's1', tabId: 1 });
    expect(userScripts.execute).toHaveBeenCalled();
    expect(unregister).toHaveBeenCalledWith({ ids: ['cmp-us-s1'] });
    const status = await userscripts.callUserScriptsApi({ type: 'us_status' });
    expect(status.status.backend).toBe('debugger');
    expect(chrome.debugger.attach).toHaveBeenCalled();
  });
});

describe('initialization ordering and retry', () => {
  it('registers listeners synchronously before storage resolves', async () => {
    const { chrome, state } = installChrome({
      seed: { [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()] },
      deferStorage: true,
    });
    const userscripts = await import('../entrypoints/background/userscripts');
    const pending = userscripts.initUserScripts();

    // No await has completed yet, but handlers must already be attached.
    expect(chrome.webNavigation.onCommitted.addListener).toHaveBeenCalledTimes(1);
    expect(chrome.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);

    state.releaseStorage();
    await pending;
    expect(chrome.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
  });

  it('resets after a failed init so a later call can retry', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript()],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    state.failGets = true;
    const userscripts = await import('../entrypoints/background/userscripts');
    await expect(userscripts.initUserScripts()).rejects.toThrow(/storage unavailable/);

    state.failGets = false;
    await userscripts.initUserScripts();
    const listed = await userscripts.callUserScriptsApi({ type: 'us_list' });
    expect(listed.success).toBe(true);
    // The listener-registration guard prevents duplicate handlers on retry.
    expect(chrome.webNavigation.onCommitted.addListener).toHaveBeenCalledTimes(1);
  });
});

describe('save/delete hardening', () => {
  it('warns and fails closed when saving an unusable match pattern', async () => {
    installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    const userscripts = await loadModule();
    const saved = await userscripts.callUserScriptsApi({
      type: 'us_save',
      script: {
        name: 'broken',
        code: 'void 0;',
        matchType: 'pattern',
        matchValue: 'example.com',
        enabled: true,
      },
    });
    expect(saved.success).toBe(true);
    expect(saved.warnings.join(' ')).toMatch(/触发条件无效/);
  });

  it('clears us-gm-tab keys for the deleted script only', async () => {
    const { store } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({ id: 's1', matchType: 'manual' }),
          storedScript({ id: 's2', matchType: 'manual' }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
        'us-gm-tab:s1:7': { a: 1 },
        'us-gm-tab:s1:8': { b: 2 },
        'us-gm-tab:s2:7': { c: 3 },
      },
    });
    const userscripts = await loadModule();
    await userscripts.callUserScriptsApi({ type: 'us_delete', id: 's1' });
    expect(store.has('us-gm-tab:s1:7')).toBe(false);
    expect(store.has('us-gm-tab:s1:8')).toBe(false);
    expect(store.has('us-gm-tab:s2:7')).toBe(true);
  });
});

describe('shim window isolation', () => {
  it('keeps granted GM functions in the script closure and off window', () => {
    const script = {
      id: 'exposure',
      name: 'exposure',
      enabled: true,
      order: 1,
      runAt: 'document_idle',
      matchType: 'manual',
      matchValue: '',
      code: '',
      grants: ['GM_getValue'],
    };
    const api = new Function(
      `${buildGmShimCode(script as any)}\nreturn { GM_getValue, GM };`,
    )() as { GM_getValue: unknown; GM: any };

    // The runtime can still use the granted API through its closure.
    expect(typeof api.GM_getValue).toBe('function');
    // The page cannot reach any GM function or namespace through window.
    expect((window as any).GM_getValue).toBeUndefined();
    expect((window as any).GM_setValue).toBeUndefined();
    expect((window as any).GM_xmlhttpRequest).toBeUndefined();
    expect((window as any).GM_cookie).toBeUndefined();
    expect((window as any).GM).toBeUndefined();
    expect((window as any).unsafeWindow).toBeUndefined();
    // Ungranted members still throw when used from the script scope.
    expect(() => api.GM.setValue('k', 1)).toThrow(/@grant GM_setValue/);
  });
});

describe('GM_webRequest session durability', () => {
  it('scopes rules to the registering tab and persists registrations', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_webRequest'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();

    // No registrations: the global <all_urls> listener must stay off.
    expect(chrome.webRequest.onBeforeRequest.addListener).not.toHaveBeenCalled();

    const registered = await dispatch(
      chrome,
      rpc('webRequest.register', {
        requestId: 'w1',
        rules: [{ selector: '*://ads.test/*', action: 'cancel' }],
      }),
      sender('https://a.test/', 7),
    );
    expect(registered.ok).toBe(true);

    const addCall = chrome.declarativeNetRequest.updateSessionRules.mock.calls.find((call: any[]) =>
      Array.isArray(call[0]?.addRules),
    );
    expect(addCall).toBeTruthy();
    const rule = addCall[0].addRules[0];
    expect(rule.condition.tabIds).toEqual([7]);
    expect(chrome.webRequest.onBeforeRequest.addListener).toHaveBeenCalledTimes(1);

    const persisted = state.sessionStore.get('us-gm-webrequest-registrations') as any[];
    expect(persisted).toHaveLength(1);
    expect(persisted[0].entries[0].source).toBeTruthy();

    // The listener forwards matching requests to the origin tab.
    const listener = state.webRequestListeners[state.webRequestListeners.length - 1];
    listener({
      url: 'https://ads.test/banner.js',
      requestId: 'r1',
      method: 'GET',
      type: 'xmlhttprequest',
      tabId: 7,
      frameId: 0,
      timeStamp: 1,
    });
    await flush();
    expect(chrome.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ type: 'us_gm_webrequest_event' }),
      { frameId: 0 },
    );

    // The callback is tab-scoped too: another tab's matching request must not
    // be reported to the registering tab.
    chrome.tabs.sendMessage.mockClear();
    listener({
      url: 'https://ads.test/banner.js',
      requestId: 'r2',
      method: 'GET',
      type: 'xmlhttprequest',
      tabId: 8,
      frameId: 0,
      timeStamp: 2,
    });
    await flush();
    expect(chrome.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('rehydrates rules after a worker restart and allocates a fresh id', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_webRequest'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    await dispatch(
      chrome,
      rpc('webRequest.register', {
        requestId: 'w1',
        rules: [{ selector: '*://ads.test/*', action: 'cancel' }],
      }),
      sender('https://a.test/', 7),
    );
    const firstId = (state.sessionRules[0] as any).id;
    expect(firstId).toBeGreaterThan(0);

    // Simulate a service-worker restart: fresh module, same session storage.
    vi.resetModules();
    await loadModule();
    expect(chrome.webRequest.onBeforeRequest.addListener.mock.calls.length).toBeGreaterThan(1);
    // The live rule must not be treated as an orphan.
    const orphanRemovals = chrome.declarativeNetRequest.updateSessionRules.mock.calls.filter(
      (call: any[]) => (call[0]?.removeRuleIds ?? []).includes(firstId),
    );
    expect(orphanRemovals).toHaveLength(0);

    await dispatch(
      chrome,
      rpc(
        'webRequest.register',
        { requestId: 'w2', rules: [{ selector: '*://ads2.test/*', action: 'block' }] },
        { clientId: 'c2' },
      ),
      sender('https://a.test/', 7),
    );
    const allRules = chrome.declarativeNetRequest.updateSessionRules.mock.calls.flatMap(
      (call: any[]) => call[0]?.addRules ?? [],
    );
    const ids = allRules.map((rule: any) => rule.id);
    expect(ids).toContain(firstId);
    expect(Math.max(...ids)).toBeGreaterThan(firstId);
  });
});

describe('built-in scripts are read-only', () => {
  it('rejects deletion and preserves code when enablement is toggled', async () => {
    const originalCode = 'window.__builtin_original = 1;';
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [
          storedScript({
            id: 'builtin-demo',
            name: '内置脚本',
            builtin: true,
            source: 'builtin',
            code: originalCode,
          }),
        ],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();

    const deleted = await dispatch(
      chrome,
      { type: 'us_delete', id: 'builtin-demo' },
      extensionSender(),
    );
    expect(deleted.success).toBe(false);
    expect(deleted.error).toMatch(/只读/);

    const saved = await dispatch(
      chrome,
      {
        type: 'us_save',
        id: 'builtin-demo',
        script: {
          ...storedScript({
            id: 'builtin-demo',
            name: '被改名的内置脚本',
            builtin: true,
            code: 'window.__hacked = 1;',
          }),
          enabled: false,
        },
      },
      extensionSender(),
    );
    expect(saved.success).toBe(true);
    expect(saved.script.code).toBe(originalCode);
    expect(saved.script.name).toBe('内置脚本');
    expect(saved.script.enabled).toBe(false);
  });
});

describe('storage writes', () => {
  it('does not publish in-memory state when the storage write fails', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ code: 'window.__original = 1;' })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    state.failSets = true;

    const failed = await dispatch(
      chrome,
      {
        type: 'us_save',
        id: 's1',
        script: storedScript({ code: 'window.__changed = 1;' }),
      },
      extensionSender(),
    );
    expect(failed.success).toBe(false);
    expect(failed.error).toMatch(/存储空间不足/);

    state.failSets = false;
    const listed = await dispatch(chrome, { type: 'us_list' }, extensionSender());
    expect(listed.scripts.find((s: any) => s.id === 's1').code).toBe('window.__original = 1;');
  });
});

describe('notification and tab lifecycle', () => {
  it('clears a notification job on button click', async () => {
    const { chrome, state } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_notification'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    const created = await dispatch(
      chrome,
      rpc('notification.create', {
        requestId: 'n1',
        title: 't',
        text: 'x',
        buttons: [{ title: 'OK' }],
        timeout: 5000,
      }),
      sender('https://a.test/'),
    );
    const id = created.value.id;
    const buttonListener = state.buttonListeners[0];
    const eventCount = () =>
      chrome.tabs.sendMessage.mock.calls.filter(
        (call: any[]) => call[1]?.type === 'us_gm_notification_event',
      ).length;

    buttonListener(id, 0);
    await flush();
    expect(chrome.notifications.clear).toHaveBeenCalledWith(id);
    const afterFirst = eventCount();
    expect(afterFirst).toBeGreaterThan(0);

    // The job is gone: a repeated click must not emit another event.
    buttonListener(id, 0);
    await flush();
    expect(eventCount()).toBe(afterFirst);
  });

  it('removes per-tab GM state on tab close without a full storage scan', async () => {
    const { chrome, state, store } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [storedScript({ grants: ['GM_saveTab', 'GM_getTabs'] })],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    await dispatch(chrome, rpc('tab.save', { value: { x: 1 } }), sender('https://a.test/', 1));
    const listed = await dispatch(chrome, rpc('tab.all', {}), sender('https://a.test/', 1));
    expect(listed.value).toEqual({ '1': { x: 1 } });

    const key = 'us-gm-tab:s1:1';
    expect(store.has(key)).toBe(true);
    chrome.storage.local.get.mockClear();
    state.tabRemovedListeners[0](1);
    await flush();
    await flush();
    expect(store.has(key)).toBe(false);
    expect(chrome.storage.local.get.mock.calls.some((call: any[]) => call[0] == null)).toBe(false);
  });
});

describe('headerless import dedupe', () => {
  it('keeps unrelated pasted scripts instead of overwriting the placeholder', async () => {
    const { chrome } = installChrome({
      seed: {
        [STORAGE_KEYS.USER_SCRIPTS]: [],
        [STORAGE_KEYS.USER_SCRIPTS_BRIDGE_TOKEN]: BRIDGE_TOKEN,
      },
    });
    await loadModule();
    await dispatch(chrome, { type: 'us_import', text: 'window.__a = 1;' }, extensionSender());
    await dispatch(chrome, { type: 'us_import', text: 'window.__b = 2;' }, extensionSender());
    const listed = await dispatch(chrome, { type: 'us_list' }, extensionSender());
    const imported = listed.scripts.filter((script: any) => script.source === 'imported');
    expect(imported).toHaveLength(2);
    expect(imported.map((script: any) => script.code).sort()).toEqual([
      'window.__a = 1;',
      'window.__b = 2;',
    ]);
  });
});
