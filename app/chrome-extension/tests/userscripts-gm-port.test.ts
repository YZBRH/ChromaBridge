// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGmShimCode, createGmBridgeCrypto, type UserScript } from 'chromabridge-shared';

const BRIDGE_TOKEN = 'f'.repeat(32);
const gmCrypto = createGmBridgeCrypto();
// Vitest runs with the extension package as cwd.
const relayPath = path.resolve(process.cwd(), 'entrypoints/userscript-bridge.content.ts');
const sharedSourcePath = path.resolve(process.cwd(), '../../packages/shared/src/userscripts.ts');

function makeScript(grants: string[]): UserScript {
  return {
    id: 's1',
    name: 's1',
    enabled: true,
    order: 1,
    runAt: 'document_start',
    matchType: 'manual',
    matchValue: '',
    code: '',
    grants,
  };
}

interface ShimApi {
  GM_getValue: (key: string, fallback?: unknown) => unknown;
  GM_setValue: (key: string, value: unknown) => void;
  GM_getTab: () => Promise<any>;
  GM_registerMenuCommand: (name: string, fn: () => void) => string;
  GM_setValues: (values: Record<string, unknown>) => Promise<void>;
  __cmpUsGmInit: () => Promise<void>;
  __cmpUsGm: { connected: boolean; instanceId: string };
}

/** Evaluate the shim and return its closure-scoped API (never window). */
function evaluateShim(shim: string): ShimApi {
  return new Function(
    `${shim}\nreturn { GM_getValue, GM_setValue, GM_getTab, GM_registerMenuCommand, GM_setValues, __cmpUsGmInit, __cmpUsGm };`,
  )() as ShimApi;
}

interface RelaySide {
  /** Relay end of the channel. */
  port: MessagePort;
  /** End transferred to the shim in the bootstrap message. */
  peer: MessagePort;
  queue: any[];
  next: (timeoutMs?: number) => Promise<any>;
  expectIdle: (ms?: number) => Promise<void>;
  dispose: () => void;
}

function relaySide(): RelaySide {
  const channel = new MessageChannel();
  const queue: any[] = [];
  let notify: (() => void) | null = null;
  const port = channel.port1;
  const peer = channel.port2;
  port.onmessage = (event) => {
    queue.push(event.data);
    notify?.();
    notify = null;
  };
  port.start();
  return {
    port,
    peer,
    queue,
    next(timeoutMs = 1000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('timed out waiting for a port message')),
          timeoutMs,
        );
        const drain = () => {
          if (!queue.length) return false;
          clearTimeout(timer);
          resolve(queue.shift());
          return true;
        };
        if (drain()) return;
        notify = () => {
          if (!drain()) notify = null;
        };
      });
    },
    async expectIdle(ms = 40) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      expect(queue).toHaveLength(0);
    },
    dispose() {
      try {
        port.close();
      } catch {
        // Already closed.
      }
      try {
        peer.close();
      } catch {
        // Already closed.
      }
    },
  };
}

/** Deliver a bootstrap message with an attached port, as the relay does. */
function dispatchBootstrap(instanceId: string, port: MessagePort, challenge: string): void {
  const event = new MessageEvent('message', {
    data: { __cmpUsBridgeBootstrap: true, instanceId, challenge },
  });
  Object.defineProperty(event, 'source', { configurable: true, value: window });
  Object.defineProperty(event, 'ports', { configurable: true, value: [port] });
  window.dispatchEvent(event);
}

function currentInstanceId(postSpy: ReturnType<typeof vi.spyOn>): string {
  const calls = postSpy.mock.calls as any[][];
  const call = calls.find(([message]) => message && message.__cmpUsBridgeConnect === true);
  expect(call).toBeTruthy();
  return String(call![0].instanceId);
}

function authKeys(token: string, challenge: string, instanceId: string) {
  const authKey = gmCrypto.deriveAuthKey(token, challenge, instanceId);
  return {
    enc: gmCrypto.deriveSubkey(authKey, 'enc'),
    mac: gmCrypto.deriveSubkey(authKey, 'mac'),
  };
}

function channelKeys(key: Uint8Array) {
  return {
    enc: gmCrypto.deriveSubkey(key, 'enc'),
    mac: gmCrypto.deriveSubkey(key, 'mac'),
  };
}

/**
 * Relay-side handshake: open the shim's hello, generate the per-execution
 * channel key and send the wrapped key back over the port.
 */
async function completeHandshake(
  relay: RelaySide,
  token: string,
  challenge: string,
  instanceId: string,
  receivedHello?: any,
): Promise<{ enc: Uint8Array; mac: Uint8Array }> {
  const auth = authKeys(token, challenge, instanceId);
  const hello = receivedHello ?? (await relay.next());
  const opened = gmCrypto.open(auth.enc, auth.mac, 'c2s', 1, hello);
  expect(opened).toMatchObject({ t: 'hello', scriptId: 's1', instanceId });
  const channelKey = gmCrypto.randomBytes(32);
  relay.port.postMessage(
    gmCrypto.seal(auth.enc, auth.mac, 's2c', 1, {
      t: 'ready',
      key: gmCrypto.b64(channelKey),
    }),
  );
  return channelKeys(channelKey);
}

afterEach(() => {
  for (const key of [
    'GM_getValue',
    'GM_setValue',
    'GM_getTab',
    'GM_registerMenuCommand',
    'GM_info',
    'GM_log',
    'unsafeWindow',
    'GM',
  ]) {
    try {
      delete (window as any)[key];
    } catch {
      // Non-configurable stub installed by the shim.
    }
  }
});

describe('GM bridge static leak checks', () => {
  it('keeps every legacy window.postMessage GM marker out of the relay and shim', () => {
    const relaySource = readFileSync(relayPath, 'utf8');
    const shimSource = readFileSync(sharedSourcePath, 'utf8');
    // These were the page-observable carriers of the token, storage values,
    // cookie results and XHR bodies before the MessagePort migration.
    const forbidden = [
      '__cmpUsBridge:',
      '__cmpUsBridgeReply:',
      '__cmpUsValueChange:',
      '__cmpUsCommand:',
      '__cmpUsCommandAck:',
      '__cmpUsXhrEvent:',
      '__cmpUsDownloadEvent:',
      '__cmpUsNotificationEvent:',
      '__cmpUsTabEvent:',
      '__cmpUsWebRequestEvent:',
    ];
    for (const marker of forbidden) {
      expect(relaySource).not.toContain(marker);
      expect(shimSource).not.toContain(marker);
    }
  });

  it('keeps window.postMessage secret-free: only instanceId + random challenge', () => {
    const relaySource = readFileSync(relayPath, 'utf8');
    const shimSource = readFileSync(sharedSourcePath, 'utf8');
    expect(relaySource).toContain('new MessageChannel()');
    expect(relaySource).toContain('__cmpUsBridgeBootstrap: true, instanceId, challenge');
    // The only window.postMessage in the shim is the reconnect signal.
    expect(shimSource).toContain(
      "window.postMessage({ [CONNECT_FLAG]: true, instanceId: INSTANCE_ID }, '*')",
    );
    expect(shimSource).not.toMatch(/window\.postMessage\([^)]*token/i);
    expect(relaySource).not.toMatch(/window\.postMessage\([^)]*token/i);
  });

  it('keeps GM functions closure-scoped: no window exposure and no expose helper', () => {
    const shimSource = readFileSync(sharedSourcePath, 'utf8');
    expect(shimSource).not.toContain('__cmpUsExpose');
    expect(shimSource).not.toContain('window.GM_getValue');
    expect(shimSource).not.toContain('window.GM =');
    expect(shimSource).toContain('const GM_getValue =');
    expect(shimSource).toContain('const GM =');
  });

  it('encrypts and authenticates every port frame', () => {
    const shimSource = readFileSync(sharedSourcePath, 'utf8');
    const relaySource = readFileSync(relayPath, 'utf8');
    for (const marker of ['deriveAuthKey', 'deriveSubkey', 'seal(', "'c2s'", "'s2c'"]) {
      expect(shimSource).toContain(marker);
      expect(relaySource).toContain(marker);
    }
  });
});

describe('GM bridge encrypted routing', () => {
  it('bootstraps, authenticates, and routes requests/events/commands over ciphertext', async () => {
    const relay = relaySide();
    const wrongRelay = relaySide();
    const postSpy = vi.spyOn(window, 'postMessage');
    const shim = buildGmShimCode(
      makeScript(['GM_getValue', 'GM_getTab', 'GM_registerMenuCommand']),
      {
        bridgeToken: BRIDGE_TOKEN,
        extensionVersion: '9.9.9',
      },
    );
    const api = evaluateShim(shim);

    const tabPromise = api.GM_getTab();
    const instanceId = currentInstanceId(postSpy);
    const challenge = gmCrypto.b64(gmCrypto.randomBytes(24));

    // A page cannot redirect the handshake by guessing another execution.
    dispatchBootstrap('not-the-instance', wrongRelay.peer, challenge);
    await wrongRelay.expectIdle();

    dispatchBootstrap(instanceId, relay.peer, challenge);
    const hello = await relay.next();
    // The hello is ciphertext; the raw frame must not contain the token.
    expect(JSON.stringify(hello)).not.toContain(BRIDGE_TOKEN);
    const keys = await completeHandshake(relay, BRIDGE_TOKEN, challenge, instanceId, hello);

    // Requests and replies are sealed with the per-execution channel key.
    const tabReq = await relay.next();
    expect(JSON.stringify(tabReq)).not.toContain('tab.get');
    const tabReqOpened = gmCrypto.open(keys.enc, keys.mac, 'c2s', 1, tabReq);
    expect(tabReqOpened).toMatchObject({ t: 'req', op: 'tab.get' });
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 1, {
        t: 'res',
        id: tabReqOpened.id,
        ok: true,
        value: { id: 42 },
      }),
    );
    await expect(tabPromise).resolves.toEqual({ id: 42 });

    // Value-change events are encrypted too; the shim updates its store.
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 2, {
        t: 'event',
        kind: 'value',
        scriptId: 's1',
        key: 'k',
        oldValue: 0,
        newValue: 1,
        deleted: false,
        originInstanceId: 'other',
        remote: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.GM_getValue('k', 0)).toBe(1);
    expect((window as any).GM_getValue).toBeUndefined();

    // Menu commands run only on the addressed execution and ack over the port.
    const menuHandler = vi.fn();
    api.GM_registerMenuCommand('Run', menuHandler);
    const menuReq = gmCrypto.open(keys.enc, keys.mac, 'c2s', 2, await relay.next());
    expect(menuReq).toMatchObject({ t: 'req', op: 'menu.register' });
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 3, {
        t: 'res',
        id: menuReq.id,
        ok: true,
        value: true,
      }),
    );

    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 4, {
        t: 'command',
        scriptId: 's1',
        id: 'm1',
        instanceId,
      }),
    );
    const ack = gmCrypto.open(keys.enc, keys.mac, 'c2s', 3, await relay.next());
    expect(ack).toEqual({ t: 'ack', id: 'm1' });
    expect(menuHandler).toHaveBeenCalledTimes(1);

    relay.dispose();
    wrongRelay.dispose();
  });

  it('ignores legacy window.postMessage RPC forged by the page and emits no secret on the window', async () => {
    const relay = relaySide();
    const postSpy = vi.spyOn(window, 'postMessage');
    const shim = buildGmShimCode(makeScript(['GM_getTab']), { bridgeToken: BRIDGE_TOKEN });
    const api = evaluateShim(shim);

    const tabPromise = api.GM_getTab();
    const instanceId = currentInstanceId(postSpy);
    const challenge = gmCrypto.b64(gmCrypto.randomBytes(24));
    dispatchBootstrap(instanceId, relay.peer, challenge);
    const keys = await completeHandshake(relay, BRIDGE_TOKEN, challenge, instanceId);
    const req = gmCrypto.open(keys.enc, keys.mac, 'c2s', 1, await relay.next());
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 1, { t: 'res', id: req.id, ok: true, value: {} }),
    );
    await expect(tabPromise).resolves.toEqual({});

    // Every shim window message is the non-secret connect signal; the token,
    // op and args never appear there.
    for (const [message] of postSpy.mock.calls as any[][]) {
      expect(message).toBeTypeOf('object');
      expect((message as any).__cmpUsBridgeConnect).toBe(true);
      expect(Object.keys(message as object).sort()).toEqual(['__cmpUsBridgeConnect', 'instanceId']);
      expect(JSON.stringify(message)).not.toContain(BRIDGE_TOKEN);
    }

    // A page-forged legacy RPC must not reach the relay port.
    const forged = new MessageEvent('message', {
      data: {
        __cmpUsBridge: BRIDGE_TOKEN,
        id: 99,
        scriptId: 's1',
        instanceId,
        op: 'storage.set',
        args: { key: 'leak', value: 'secret' },
      },
    });
    Object.defineProperty(forged, 'source', { configurable: true, value: window });
    window.dispatchEvent(forged);
    // Legacy event/command markers are ignored too.
    for (const marker of ['__cmpUsCommandAck', '__cmpUsValueChange', '__cmpUsXhrEvent']) {
      const event = new MessageEvent('message', {
        data: { [marker]: BRIDGE_TOKEN, scriptId: 's1', instanceId, id: 1 },
      });
      Object.defineProperty(event, 'source', { configurable: true, value: window });
      window.dispatchEvent(event);
    }
    await relay.expectIdle();

    relay.dispose();
  });

  it('normal GM_getValue/GM_setValue still work through the encrypted channel', async () => {
    const relay = relaySide();
    const postSpy = vi.spyOn(window, 'postMessage');
    const shim = buildGmShimCode(makeScript(['GM_getValue', 'GM_setValue']), {
      bridgeToken: BRIDGE_TOKEN,
    });
    const api = evaluateShim(shim);

    const init = api.__cmpUsGmInit();
    const instanceId = currentInstanceId(postSpy);
    const challenge = gmCrypto.b64(gmCrypto.randomBytes(24));
    dispatchBootstrap(instanceId, relay.peer, challenge);
    const keys = await completeHandshake(relay, BRIDGE_TOKEN, challenge, instanceId);

    const listReq = gmCrypto.open(keys.enc, keys.mac, 'c2s', 1, await relay.next());
    expect(listReq).toMatchObject({ t: 'req', op: 'storage.list' });
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 1, {
        t: 'res',
        id: listReq.id,
        ok: true,
        value: { theme: 'dark' },
      }),
    );
    await init;
    expect(api.GM_getValue('theme', 'light')).toBe('dark');

    api.GM_setValue('theme', 'light');
    const setReq = gmCrypto.open(keys.enc, keys.mac, 'c2s', 2, await relay.next());
    expect(setReq).toMatchObject({
      t: 'req',
      op: 'storage.set',
      args: { key: 'theme', value: 'light' },
    });
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 2, {
        t: 'res',
        id: setReq.id,
        ok: true,
        value: true,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(api.GM_getValue('theme', 'dark')).toBe('light');

    relay.dispose();
  });
});

describe('GM bridge page-capture resistance', () => {
  it('a page listener capturing the transferred port sees only ciphertext and cannot forge', async () => {
    const relay = relaySide();
    const postSpy = vi.spyOn(window, 'postMessage');
    const shim = buildGmShimCode(makeScript(['GM_getTab']), { bridgeToken: BRIDGE_TOKEN });
    const api = evaluateShim(shim);

    // The page installs a window listener and captures the same port the shim
    // receives (both run in the MAIN world).
    const capturedFrames: any[] = [];
    let capturedPort: MessagePort | null = null;
    const pageListener = (event: MessageEvent) => {
      const data = event.data as any;
      if (!data || data.__cmpUsBridgeBootstrap !== true) return;
      capturedPort = (event.ports && event.ports[0]) || null;
      if (!capturedPort) return;
      capturedPort.addEventListener('message', (frame) => capturedFrames.push(frame.data));
      try {
        capturedPort.start();
      } catch {
        // Already started by the shim.
      }
    };
    window.addEventListener('message', pageListener);

    const tabPromise = api.GM_getTab();
    const instanceId = currentInstanceId(postSpy);
    const challenge = gmCrypto.b64(gmCrypto.randomBytes(24));
    dispatchBootstrap(instanceId, relay.peer, challenge);
    const keys = await completeHandshake(relay, BRIDGE_TOKEN, challenge, instanceId);

    const req = gmCrypto.open(keys.enc, keys.mac, 'c2s', 1, await relay.next());
    const SECRET = 'cookie=super-secret-value';
    const responseFrame = gmCrypto.seal(keys.enc, keys.mac, 's2c', 1, {
      t: 'res',
      id: req.id,
      ok: true,
      value: { cookies: SECRET },
    });
    relay.port.postMessage(responseFrame);
    await expect(tabPromise).resolves.toEqual({ cookies: SECRET });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(capturedPort).toBeTruthy();
    // The page saw the hello and the response, but only as ciphertext.
    expect(capturedFrames.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(capturedFrames)).not.toContain(SECRET);
    expect(JSON.stringify(capturedFrames)).not.toContain(BRIDGE_TOKEN);
    expect(JSON.stringify(capturedFrames)).not.toContain('storage.list');

    // Without the token/channel key it cannot open the response (wrong key).
    const guessed = gmCrypto.deriveSubkey(gmCrypto.randomBytes(32), 'enc');
    const guessedMac = gmCrypto.deriveSubkey(gmCrypto.randomBytes(32), 'mac');
    expect(() => gmCrypto.open(guessed, guessedMac, 's2c', 1, responseFrame)).toThrow();

    // A plaintext forged request is rejected by the relay (it is not a sealed
    // frame) and never reaches the service worker.
    const forgedFrame = {
      t: 'req',
      id: 99,
      op: 'storage.set',
      args: { key: 'pwn', value: '1' },
    };
    capturedPort!.postMessage(forgedFrame);
    const seenByRelay = await relay.next();
    expect(seenByRelay).toEqual(forgedFrame);
    expect(() => gmCrypto.open(keys.enc, keys.mac, 'c2s', 2, seenByRelay)).toThrow();

    relay.dispose();
    window.removeEventListener('message', pageListener);
  });

  it('rejects replayed captured request frames', async () => {
    const relay = relaySide();
    const postSpy = vi.spyOn(window, 'postMessage');
    const shim = buildGmShimCode(makeScript(['GM_getTab']), { bridgeToken: BRIDGE_TOKEN });
    const api = evaluateShim(shim);

    const tabPromise = api.GM_getTab();
    const instanceId = currentInstanceId(postSpy);
    const challenge = gmCrypto.b64(gmCrypto.randomBytes(24));
    dispatchBootstrap(instanceId, relay.peer, challenge);
    const keys = await completeHandshake(relay, BRIDGE_TOKEN, challenge, instanceId);

    const capturedReq = await relay.next();
    const opened = gmCrypto.open(keys.enc, keys.mac, 'c2s', 1, capturedReq);
    relay.port.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 's2c', 1, { t: 'res', id: opened.id, ok: true, value: {} }),
    );
    await expect(tabPromise).resolves.toEqual({});

    // Replaying the exact same frame is out of sequence and must be dropped.
    relay.port.postMessage(capturedReq);
    await relay.expectIdle();
    relay.dispose();
  });
});

/** Inbox for a MessagePort owned by the simulated MAIN-world shim. */
function inbox(port: MessagePort) {
  const queue: any[] = [];
  let notify: (() => void) | null = null;
  port.onmessage = (event) => {
    queue.push(event.data);
    notify?.();
    notify = null;
  };
  try {
    port.start();
  } catch {
    // Already started.
  }
  return {
    next(timeoutMs = 1000) {
      return new Promise<any>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('timed out waiting for a shim port message')),
          timeoutMs,
        );
        const drain = () => {
          if (!queue.length) return false;
          clearTimeout(timer);
          resolve(queue.shift());
          return true;
        };
        if (drain()) return;
        notify = () => {
          if (!drain()) notify = null;
        };
      });
    },
    async expectIdle(ms = 40) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      expect(queue).toHaveLength(0);
    },
  };
}

interface RelayHarness {
  listeners: Array<(message: any, sender: any, sendResponse: (response?: any) => void) => any>;
  sendMessage: ReturnType<typeof vi.fn>;
  cleanup: () => void;
}

async function startRelay(token = BRIDGE_TOKEN): Promise<RelayHarness> {
  vi.resetModules();
  delete (window as any).__cmpUsRelayInstalled;
  const previousChrome = (globalThis as any).chrome;
  const previousDefine = (globalThis as any).defineContentScript;
  const listeners: RelayHarness['listeners'] = [];
  const sendMessage = vi.fn(async () => ({ ok: true, value: 'ok' }));
  (globalThis as any).defineContentScript = (definition: any) => definition;
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: token })),
      },
    },
    runtime: {
      sendMessage,
      onMessage: { addListener: (fn: RelayHarness['listeners'][number]) => listeners.push(fn) },
    },
  };
  const addListenerSpy = vi.spyOn(window, 'addEventListener');
  const mod: any = await import('../entrypoints/userscript-bridge.content');
  mod.default.main();
  const windowListeners = addListenerSpy.mock.calls.filter(
    ([type]) => type === 'message' || type === 'pagehide',
  );
  return {
    listeners,
    sendMessage,
    cleanup() {
      for (const [type, fn] of windowListeners) {
        window.removeEventListener(type as string, fn as EventListener);
      }
      (globalThis as any).chrome = previousChrome;
      (globalThis as any).defineContentScript = previousDefine;
    },
  };
}

/** Ask the relay to create a channel and return the transferred shim port. */
function relayBootstrap(instanceId: string) {
  const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined);
  const event = new MessageEvent('message', {
    data: { __cmpUsBridgeConnect: true, instanceId },
  });
  Object.defineProperty(event, 'source', { configurable: true, value: window });
  window.dispatchEvent(event);
  const calls = postSpy.mock.calls as any[][];
  const call = calls.find(([message]) => message && message.__cmpUsBridgeBootstrap === true);
  expect(call).toBeTruthy();
  const bootstrap = call![0];
  const transferred = call![2] as MessagePort[] | undefined;
  expect(transferred).toHaveLength(1);
  return { shimPort: transferred![0], bootstrap, postSpy };
}

/** Perform the encrypted handshake from the shim side against the real relay. */
async function shimHandshake(
  shimPort: MessagePort,
  shimInbox: ReturnType<typeof inbox>,
  bootstrap: any,
  token = BRIDGE_TOKEN,
  instanceId = String(bootstrap.instanceId),
) {
  const auth = authKeys(token, String(bootstrap.challenge), instanceId);
  shimPort.postMessage(
    gmCrypto.seal(auth.enc, auth.mac, 'c2s', 1, {
      t: 'hello',
      scriptId: 's1',
      instanceId,
    }),
  );
  const readyFrame = await shimInbox.next();
  expect(JSON.stringify(readyFrame)).not.toContain(BRIDGE_TOKEN);
  const ready = gmCrypto.open(auth.enc, auth.mac, 's2c', 1, readyFrame);
  expect(ready.t).toBe('ready');
  return channelKeys(gmCrypto.unb64(ready.key));
}

describe('GM bridge relay security boundary', () => {
  it('drops pre-auth/forged traffic and only routes frames sealed with the channel key', async () => {
    const relay = await startRelay();
    const instanceId = `i-${Math.random().toString(36).slice(2)}`;
    const { shimPort, bootstrap, postSpy } = relayBootstrap(instanceId);
    const shim = inbox(shimPort);

    // The bootstrap is the only window.postMessage payload: instance id plus a
    // random challenge, never the token or a payload.
    expect(Object.keys(bootstrap).sort()).toEqual([
      '__cmpUsBridgeBootstrap',
      'challenge',
      'instanceId',
    ]);
    expect(JSON.stringify(bootstrap)).not.toContain(BRIDGE_TOKEN);

    // A plaintext request before authentication is not a sealed frame and
    // closes the channel without reaching the service worker.
    shimPort.postMessage({ t: 'req', id: 1, op: 'storage.list' });
    await shim.expectIdle();
    expect(relay.sendMessage).not.toHaveBeenCalled();

    // Legacy page-forged RPC/event/command messages never reach the port or SW.
    for (const forged of [
      { __cmpUsBridge: BRIDGE_TOKEN, id: 2, scriptId: 's1', instanceId, op: 'storage.list' },
      { __cmpUsBridgeReply: BRIDGE_TOKEN, id: 1, scriptId: 's1', instanceId, ok: true },
      { __cmpUsCommandAck: BRIDGE_TOKEN, scriptId: 's1', id: 'm1', instanceId },
    ]) {
      const event = new MessageEvent('message', { data: forged });
      Object.defineProperty(event, 'source', { configurable: true, value: window });
      window.dispatchEvent(event);
    }
    await shim.expectIdle();
    expect(relay.sendMessage).not.toHaveBeenCalled();
    // No extra bootstrap was created for legacy/forged traffic.
    expect(
      postSpy.mock.calls.filter(([message]: any[]) => message?.__cmpUsBridgeBootstrap === true),
    ).toHaveLength(1);

    // Fresh channel: correct token authenticates and only then are requests
    // routed. Requests are ciphertext on the wire.
    const second = relayBootstrap(`${instanceId}-2`);
    const shim2 = inbox(second.shimPort);
    const keys = await shimHandshake(
      second.shimPort,
      shim2,
      second.bootstrap,
      BRIDGE_TOKEN,
      `${instanceId}-2`,
    );

    const reqFrame = gmCrypto.seal(keys.enc, keys.mac, 'c2s', 1, {
      t: 'req',
      id: 3,
      op: 'storage.list',
    });
    expect(JSON.stringify(reqFrame)).not.toContain('storage.list');
    second.shimPort.postMessage(reqFrame);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relay.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'us_gm_rpc',
        token: BRIDGE_TOKEN,
        scriptId: 's1',
        instanceId: `${instanceId}-2`,
        op: 'storage.list',
      }),
    );
    const resFrame = await shim2.next();
    expect(gmCrypto.open(keys.enc, keys.mac, 's2c', 1, resFrame)).toMatchObject({
      t: 'res',
      id: 3,
      ok: true,
      value: 'ok',
    });

    // Value-change events are pushed as ciphertext over the channel.
    relay.listeners[0](
      {
        type: 'us_gm_value_changed',
        scriptId: 's1',
        key: 'k',
        oldValue: 0,
        newValue: 1,
        deleted: false,
        clientId: 'other',
        originInstanceId: `${instanceId}-2`,
        skipMatch: true,
      },
      {},
      () => undefined,
    );
    const valueFrame = await shim2.next();
    expect(JSON.stringify(valueFrame)).not.toContain(BRIDGE_TOKEN);
    expect(gmCrypto.open(keys.enc, keys.mac, 's2c', 2, valueFrame)).toMatchObject({
      t: 'event',
      kind: 'value',
      scriptId: 's1',
      key: 'k',
    });

    // Menu commands are addressed to one execution and ack over the channel.
    let commandResponse: any;
    const keepOpen = relay.listeners[0](
      { type: 'us_gm_command', scriptId: 's1', commandId: 'm1', instanceId: `${instanceId}-2` },
      {},
      (response?: any) => {
        commandResponse = response;
      },
    );
    expect(keepOpen).toBe(true);
    const commandFrame = await shim2.next();
    expect(gmCrypto.open(keys.enc, keys.mac, 's2c', 3, commandFrame)).toMatchObject({
      t: 'command',
      scriptId: 's1',
      id: 'm1',
      instanceId: `${instanceId}-2`,
    });
    // The ack must be sealed with the channel key.
    second.shimPort.postMessage(
      gmCrypto.seal(keys.enc, keys.mac, 'c2s', 2, { t: 'ack', id: 'm1' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(commandResponse).toEqual({ ok: true });

    relay.cleanup();
  });

  it('closes the port when the handshake proof uses the wrong token', async () => {
    const relay = await startRelay();
    const instanceId = `i-${Math.random().toString(36).slice(2)}`;
    const { shimPort, bootstrap } = relayBootstrap(instanceId);
    const shim = inbox(shimPort);

    const auth = authKeys('wrong-token', String(bootstrap.challenge), instanceId);
    shimPort.postMessage(
      gmCrypto.seal(auth.enc, auth.mac, 'c2s', 1, {
        t: 'hello',
        scriptId: 's1',
        instanceId,
      }),
    );
    // No ready frame and no request is forwarded to the service worker.
    await shim.expectIdle();
    shimPort.postMessage({ t: 'req', id: 1, op: 'storage.list' });
    await shim.expectIdle();
    expect(relay.sendMessage).not.toHaveBeenCalled();

    relay.cleanup();
  });
});
