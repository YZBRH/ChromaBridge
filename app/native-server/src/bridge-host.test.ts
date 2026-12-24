import { afterEach, describe, expect, test } from '@jest/globals';
import { createServer, type Server as HttpServer } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import {
  createClientProof,
  createServerProof,
  formatTokenFingerprint,
  formatTokenForDisplay,
  isValidToken,
  normalizeToken,
  safeEqualHex,
  verifyHubProof,
} from './bridge-auth';
import { BridgeHost } from './bridge-host';
import type { BackgroundBrowserOptions } from './background-browser';

const TEST_TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const EXTENSION_ORIGIN = 'chrome-extension://cdkefhjjhbjddbbgginjcefgiamkkghp';

interface Harness {
  httpServer: HttpServer;
  bridge: BridgeHost;
  port: number;
}

const cleanups: Array<() => Promise<void> | void> = [];

async function startHarness(token: string | null): Promise<Harness> {
  const bridge = new BridgeHost({ authToken: token });
  const httpServer = createServer();
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as AddressInfo).port;
  bridge.attach(httpServer, port);

  const cleanup = async () => {
    await bridge.shutdown();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };
  cleanups.push(cleanup);
  return { httpServer, bridge, port };
}

interface Inbox {
  queue: any[];
  waiters: Array<{ resolve: (message: any) => void; timer: NodeJS.Timeout }>;
}

const inboxes = new WeakMap<WebSocket, Inbox>();

function connect(port: number, origin = EXTENSION_ORIGIN): WebSocket {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/bridge`, { origin });
  // Rejections (403 upgrade, auth close) surface as client errors; tests assert
  // on close/messages instead.
  ws.on('error', () => {});
  const inbox: Inbox = { queue: [], waiters: [] };
  inboxes.set(ws, inbox);
  // Buffer every frame: the bridge can send auth_ok and server_started back to
  // back in the same tick.
  ws.on('message', (raw) => {
    let message: any;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    const waiter = inbox.waiters.shift();
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else {
      inbox.queue.push(message);
    }
  });
  return ws;
}

function nextMessage(ws: WebSocket, timeoutMs = 3000, label = 'message'): Promise<any> {
  const inbox = inboxes.get(ws);
  if (!inbox) return Promise.reject(new Error('No inbox for socket'));
  if (inbox.queue.length > 0) {
    const message = inbox.queue.shift();
    console.log(`[test] ${label}:`, message.type);
    return Promise.resolve(message);
  }
  return new Promise((resolve, reject) => {
    const waiter = {
      resolve: (message: any) => {
        console.log(`[test] ${label}:`, message.type);
        resolve(message);
      },
      timer: setTimeout(() => {
        inbox.waiters = inbox.waiters.filter((w) => w !== waiter);
        reject(new Error(`Timed out waiting for ${label}`));
      }, timeoutMs),
    };
    inbox.waiters.push(waiter);
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for close')), timeoutMs);
    ws.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

describe('pairing token helpers', () => {
  test('normalizes display dashes and whitespace', () => {
    expect(normalizeToken('  A1B2-C3D4 E5F6 ')).toBe('a1b2c3d4e5f6');
    expect(formatTokenForDisplay(TEST_TOKEN)).toBe('a1b2-c3d4-e5f6-0718-293a-4b5c-6d7e-8f90');
    expect(isValidToken(TEST_TOKEN)).toBe(true);
    expect(isValidToken('short')).toBe(false);
  });

  test('fingerprints are stable, non-reversible and do not contain the token', () => {
    const fingerprint = formatTokenFingerprint(TEST_TOKEN);
    expect(fingerprint).toMatch(/^fp-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
    expect(fingerprint).toBe(formatTokenFingerprint(` ${TEST_TOKEN.toUpperCase()} `));
    expect(fingerprint).not.toContain(TEST_TOKEN.slice(0, 8));
    expect(formatTokenFingerprint('f'.repeat(32))).not.toBe(fingerprint);
  });

  test('client and server proofs are domain separated', () => {
    const client = createClientProof(TEST_TOKEN, 'nonce-a', 'nonce-b');
    const server = createServerProof(TEST_TOKEN, 'nonce-a', 'nonce-b');
    expect(client).not.toBe(server);
    expect(safeEqualHex(client, client)).toBe(true);
    expect(safeEqualHex(client, server)).toBe(false);
    expect(safeEqualHex(client, 'not-hex')).toBe(false);
  });
});

describe('bridge handshake', () => {
  test('accepts the extension when the client proof is correct', async () => {
    const { bridge, port } = await startHarness(TEST_TOKEN);
    const ws = connect(port);

    const challenge = await nextMessage(ws);
    expect(challenge.type).toBe('bridge_auth_challenge');
    const serverNonce = challenge.payload.nonce;
    expect(serverNonce).toMatch(/^[0-9a-f]{32}$/);

    const clientNonce = '0123456789abcdef0123456789abcdef';
    ws.send(
      JSON.stringify({
        type: 'bridge_auth_response',
        payload: {
          clientNonce,
          proof: createClientProof(TEST_TOKEN, serverNonce, clientNonce),
        },
      }),
    );

    const ok = await nextMessage(ws);
    expect(ok.type).toBe('bridge_auth_ok');
    expect(ok.payload.proof).toBe(createServerProof(TEST_TOKEN, serverNonce, clientNonce));

    const started = await nextMessage(ws);
    expect(started.type).toBe('server_started');
    expect(bridge.isExtensionConnected()).toBe(true);

    ws.close();
  });

  test('rejects a wrong client proof and closes the socket', async () => {
    const { bridge, port } = await startHarness(TEST_TOKEN);
    const ws = connect(port);

    const challenge = await nextMessage(ws);
    ws.send(
      JSON.stringify({
        type: 'bridge_auth_response',
        payload: {
          clientNonce: '0123456789abcdef0123456789abcdef',
          proof: createClientProof(
            'ffffffffffffffffffffffffffffffff',
            challenge.payload.nonce,
            '0123456789abcdef0123456789abcdef',
          ),
        },
      }),
    );

    const failed = await nextMessage(ws);
    expect(failed.type).toBe('bridge_auth_failed');
    expect(failed.payload.reason).toBe('invalid_proof');
    await waitForClose(ws);
    expect(bridge.isExtensionConnected()).toBe(false);
  });

  test('an unauthenticated newcomer cannot evict the authenticated extension', async () => {
    const { bridge, port } = await startHarness(TEST_TOKEN);
    const real = connect(port);
    const challenge = await nextMessage(real, 3000, 'real challenge');
    const clientNonce = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    real.send(
      JSON.stringify({
        type: 'bridge_auth_response',
        payload: {
          clientNonce,
          proof: createClientProof(TEST_TOKEN, challenge.payload.nonce, clientNonce),
        },
      }),
    );
    await nextMessage(real, 3000, 'real auth_ok'); // bridge_auth_ok
    await nextMessage(real, 3000, 'real server_started'); // server_started
    expect(bridge.isExtensionConnected()).toBe(true);

    const attacker = connect(port);
    await nextMessage(attacker, 3000, 'attacker challenge'); // challenge
    attacker.send(JSON.stringify({ type: 'start', payload: { port } }));
    const failed = await nextMessage(attacker, 3000, 'attacker auth_failed');
    expect(failed.type).toBe('bridge_auth_failed');
    await waitForClose(attacker);

    expect(bridge.isExtensionConnected()).toBe(true);
    expect(real.readyState).toBe(WebSocket.OPEN);
    real.close();
  });

  test('a second authenticated connection is kept as standby instead of evicting the first', async () => {
    const { bridge, port } = await startHarness(TEST_TOKEN);
    const authenticate = async (label: string) => {
      const ws = connect(port);
      const challenge = await nextMessage(ws, 3000, `${label} challenge`);
      const clientNonce = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      ws.send(
        JSON.stringify({
          type: 'bridge_auth_response',
          payload: {
            clientNonce,
            proof: createClientProof(TEST_TOKEN, challenge.payload.nonce, clientNonce),
          },
        }),
      );
      await nextMessage(ws, 3000, `${label} auth_ok`);
      await nextMessage(ws, 3000, `${label} server_started`);
      return ws;
    };

    const first = await authenticate('first');
    const second = await authenticate('second');
    await new Promise((r) => setTimeout(r, 100));

    // Both Chrome profiles stay connected: closing the first one was what made
    // two profiles evict each other in a reconnect loop.
    expect(first.readyState).toBe(WebSocket.OPEN);
    expect(second.readyState).toBe(WebSocket.OPEN);
    expect(bridge.isExtensionConnected()).toBe(true);

    // Requests go to the newest authenticated socket.
    bridge.sendMessage({ type: 'active_probe' });
    const probe = await nextMessage(second, 3000, 'active probe');
    expect(probe.type).toBe('active_probe');

    // A windowless background Chrome must not keep tool routing: the instance
    // that reports real windows becomes active.
    const firstId = '11111111-1111-4111-8111-111111111111';
    const secondId = '22222222-2222-4222-8222-222222222222';
    const baseInfo = {
      extensionVersion: '2.3.7',
      browserName: 'Chrome',
      browserVersion: '150.0.0.0',
      userAgent: 'Mozilla/5.0 Chrome/150.0.0.0',
      platform: 'Win32',
      os: 'win',
      arch: 'x86-64',
      language: 'zh-CN',
      languages: ['zh-CN', 'en'],
      incognito: false,
      background: false,
      focusedWindowId: 1,
      tabCount: 10,
      activeTab: { id: 5, title: 'Example', url: 'https://example.com/' },
      reportedAt: Date.now(),
    };
    first.send(
      JSON.stringify({
        type: 'client_info',
        payload: { ...baseInfo, instanceId: firstId, alias: '工作', windowCount: 2 },
      }),
    );
    second.send(
      JSON.stringify({
        type: 'client_info',
        payload: {
          ...baseInfo,
          instanceId: secondId,
          alias: '后台',
          windowCount: 0,
          background: true,
        },
      }),
    );
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const list = bridge.listInstances();
        const preferred = list[0];
        if (preferred?.instanceId === firstId && preferred.active && list.length === 2) {
          resolve();
          return;
        }
        if (Date.now() - started > 3000) {
          reject(new Error('Timed out waiting for instance metadata'));
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });
    bridge.sendMessage({ type: 'window_probe' });
    const windowProbe = await nextMessage(first, 3000, 'window-aware probe');
    expect(windowProbe.type).toBe('window_probe');

    const instances = bridge.listInstances();
    expect(instances).toHaveLength(2);
    expect(instances[0].instanceId).toBe(firstId);
    expect(instances[0].active).toBe(true);
    expect(instances[0].alias).toBe('工作');
    expect(instances[0].browserVersion).toBe('150.0.0.0');
    expect(instances[0].windowCount).toBe(2);
    expect(instances[0].activeTab?.title).toBe('Example');
    expect(instances[1].instanceId).toBe(secondId);
    expect(instances[1].active).toBe(false);
    expect(instances[1].background).toBe(true);

    // "user" is a sentinel for the newest non-background instance.
    const userRouted = bridge.sendRequestToExtensionAndWait({ ping: 2 }, 'probe', 3000, {
      instanceId: 'user',
    });
    const userRequest = await nextMessage(first, 3000, 'user-routed probe');
    expect(userRequest.type).toBe('probe');
    first.send(
      JSON.stringify({ responseToRequestId: userRequest.requestId, payload: { ok: 'user' } }),
    );
    await expect(userRouted).resolves.toMatchObject({
      ok: 'user',
      effectiveInstanceId: firstId,
      fellBack: false,
    });

    // Without instanceId the background instance wins even though the user
    // instance has more windows.
    let markUsed = 0;
    let startedWith: any = null;
    bridge.setBackgroundBrowserController({
      enabled: true,
      ensureStarted: async (_force?: boolean, options?: any) => {
        startedWith = options;
        return true;
      },
      markUsed: () => {
        markUsed += 1;
      },
      status: () => ({
        enabled: true,
        running: true,
        starting: false,
        mode: 'private',
        profileName: null,
        pid: 1,
        devtoolsPort: 1,
        browserPath: null,
        extensionPath: null,
        profileDir: null,
        headless: true,
        startedAt: 0,
        lastUsedAt: 0,
        lastError: null,
      }),
      stop: async () => {},
      dispose: () => {},
    });
    const defaultRouted = bridge.sendRequestToExtensionAndWait({ ping: 3 }, 'probe', 3000);
    const bgRequest = await nextMessage(second, 3000, 'default background probe');
    expect(bgRequest.type).toBe('probe');
    second.send(
      JSON.stringify({ responseToRequestId: bgRequest.requestId, payload: { ok: 'background' } }),
    );
    await expect(defaultRouted).resolves.toMatchObject({
      ok: 'background',
      effectiveInstanceId: secondId,
      fellBack: false,
    });
    expect(markUsed).toBeGreaterThan(0);

    const explicitBackground = bridge.sendRequestToExtensionAndWait({ ping: 4 }, 'probe', 3000, {
      instanceId: 'background',
    });
    const bgRequest2 = await nextMessage(second, 3000, 'explicit background probe');
    second.send(
      JSON.stringify({ responseToRequestId: bgRequest2.requestId, payload: { ok: 'bg2' } }),
    );
    await expect(explicitBackground).resolves.toMatchObject({
      ok: 'bg2',
      effectiveInstanceId: secondId,
      fellBack: false,
    });

    // An explicit start forwards mode/visibility to the controller.
    startedWith = null;
    await bridge.ensureBackgroundBrowser({ mode: 'regular', headless: false });
    expect(startedWith).toEqual({ mode: 'regular', headless: false });

    // Explicit instanceId routes the request to that profile only.
    const routed = bridge.sendRequestToExtensionAndWait({ ping: 1 }, 'probe', 3000, {
      instanceId: secondId,
    });
    const probeRequest = await nextMessage(second, 3000, 'routed probe');
    expect(probeRequest.type).toBe('probe');
    second.send(
      JSON.stringify({ responseToRequestId: probeRequest.requestId, payload: { ok: 'second' } }),
    );
    await expect(routed).resolves.toMatchObject({
      ok: 'second',
      effectiveInstanceId: secondId,
      fellBack: false,
    });

    await expect(
      bridge.sendRequestToExtensionAndWait({}, 'probe', 1000, { instanceId: 'missing-id' }),
    ).rejects.toThrow(/not connected/);

    first.close();
    second.close();
  });

  test('rejects an empty or malformed pairing token at construction', () => {
    expect(() => new BridgeHost({ authToken: '----' })).toThrow(/Invalid pairing token/);
    expect(() => new BridgeHost({ authToken: 'abc' })).toThrow(/Invalid pairing token/);
  });

  test('hub proof lets a second process verify the running hub', () => {
    const bridge = new BridgeHost({ authToken: TEST_TOKEN });
    const nonce = 'abcdefabcdefabcdefabcdefabcdefab';
    const proof = bridge.createHubProof(nonce);
    expect(proof).toBeTruthy();
    expect(verifyHubProof(TEST_TOKEN, nonce, proof!)).toBe(true);
    expect(verifyHubProof('ffffffffffffffffffffffffffffffff', nonce, proof!)).toBe(false);
  });

  test('HTTP token verification accepts normalized forms only', () => {
    const bridge = new BridgeHost({ authToken: TEST_TOKEN });
    expect(bridge.verifyToken(TEST_TOKEN)).toBe(true);
    expect(bridge.verifyToken('a1b2-c3d4-e5f6-0718-293a-4b5c-6d7e-8f90')).toBe(true);
    expect(bridge.verifyToken('A1B2C3D4E5F60718293A4B5C6D7E8F90')).toBe(true);
    expect(bridge.verifyToken('ffffffffffffffffffffffffffffffff')).toBe(false);
    expect(bridge.verifyToken('')).toBe(false);
    expect(bridge.verifyToken(undefined)).toBe(false);
  });

  test('rejects non-extension origins before the upgrade', async () => {
    const { port } = await startHarness(TEST_TOKEN);
    const ws = connect(port, 'https://example.com');
    await waitForClose(ws);
  });

  test('does not accept traffic before authentication', async () => {
    const { bridge, port } = await startHarness(TEST_TOKEN);
    const ws = connect(port);
    await nextMessage(ws); // challenge
    ws.send(JSON.stringify({ type: 'start', payload: { port } }));
    const failed = await nextMessage(ws);
    expect(failed.type).toBe('bridge_auth_failed');
    expect(failed.payload.reason).toBe('auth_required');
    await waitForClose(ws);
    expect(bridge.isExtensionConnected()).toBe(false);
  });

  test('keeps the legacy path when authentication is disabled', async () => {
    const { bridge, port } = await startHarness(null);
    const ws = connect(port);
    const started = await nextMessage(ws);
    expect(started.type).toBe('server_started');
    expect(bridge.isExtensionConnected()).toBe(true);
    ws.close();
  });
});

describe('connection-scoped pending requests and errors', () => {
  test('closing a standby socket rejects the requests sent to it', async () => {
    const { bridge, port } = await startHarness(null);
    const first = connect(port);
    await nextMessage(first, 3000, 'first started');
    const second = connect(port);
    await nextMessage(second, 3000, 'second started');

    const standby = bridge.listInstances().find((instance) => !instance.active);
    expect(standby).toBeTruthy();
    const pending = bridge.sendRequestToExtensionAndWait({ ping: 1 }, 'probe', 3000, {
      instanceId: standby!.instanceId,
    });
    const frame = await nextMessage(first, 3000, 'standby probe');
    expect(frame.type).toBe('probe');

    const started = Date.now();
    first.close();
    await expect(pending).rejects.toThrow(/disconnected while waiting/i);
    expect(Date.now() - started).toBeLessThan(1500);

    second.close();
  });

  test('invalid directives from a standby are reported to that socket only', async () => {
    const { port } = await startHarness(null);
    const first = connect(port);
    await nextMessage(first, 3000, 'first started');
    const second = connect(port);
    await nextMessage(second, 3000, 'second started');

    first.send(JSON.stringify({ type: 'bogus_directive' }));
    const error = await nextMessage(first, 3000, 'standby error');
    expect(error.type).toBe('error_from_native_host');
    expect(error.payload?.message).toMatch(/Unknown message type/);
    await expect(nextMessage(second, 250)).rejects.toThrow(/Timed out/);

    first.close();
    second.close();
  });
});

describe('managed background instances', () => {
  function infoFor(instanceId: string) {
    return {
      instanceId,
      alias: instanceId,
      extensionVersion: '2.3.7',
      browserName: 'Chrome',
      browserVersion: '150.0.0.0',
      userAgent: 'Mozilla/5.0 Chrome/150.0.0.0',
      platform: 'Linux',
      os: 'linux',
      arch: 'x86-64',
      language: 'en',
      languages: ['en'],
      incognito: false,
      background: true,
      windowCount: 0,
      focusedWindowId: null,
      tabCount: 0,
      activeTab: null,
      reportedAt: Date.now(),
    };
  }

  async function waitForInstances(bridge: BridgeHost, expectedIds: string[]): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const present = new Set(bridge.listInstances().map((item) => item.instanceId));
        if (expectedIds.every((id) => present.has(id))) {
          resolve();
          return;
        }
        if (Date.now() - started > 3000) {
          reject(new Error('Timed out waiting for instance metadata'));
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });
  }

  test('routes two background sockets by instanceId and marks the right instance used', async () => {
    const { bridge, port } = await startHarness(null);
    const usage = new Map<string, number>();
    bridge.configureBackgroundBrowser(
      { enabled: true, bridgePort: port, token: 'a'.repeat(32) },
      {
        createController: (options) => {
          const instanceId = options.instanceId as string;
          let running = false;
          const status = () => ({
            enabled: true,
            running,
            starting: false,
            mode: 'private' as const,
            profileName: null,
            pid: 1,
            devtoolsPort: null,
            browserPath: null,
            extensionPath: null,
            profileDir: null,
            headless: true,
            startedAt: running ? 1 : null,
            lastUsedAt: null,
            lastError: null,
            instanceId,
            alias: options.alias ?? '',
            profileRetained: false,
          });
          return {
            enabled: true,
            ensureStarted: async () => {
              running = true;
              return true;
            },
            markUsed: () => {
              usage.set(instanceId, (usage.get(instanceId) ?? 0) + 1);
            },
            status,
            stop: async () => {
              running = false;
            },
            dispose: () => {
              running = false;
            },
          };
        },
      },
    );

    const statuses = await bridge.startBackgroundBrowsers(2);
    expect(statuses).toHaveLength(2);
    const firstId = statuses[0].instanceId as string;
    const secondId = statuses[1].instanceId as string;
    expect(firstId).not.toBe(secondId);

    const first = connect(port);
    await nextMessage(first, 3000, 'first started');
    const second = connect(port);
    await nextMessage(second, 3000, 'second started');
    first.send(JSON.stringify({ type: 'client_info', payload: infoFor(firstId) }));
    second.send(JSON.stringify({ type: 'client_info', payload: infoFor(secondId) }));
    await waitForInstances(bridge, [firstId, secondId]);

    const routeTo = async (label: string, instanceId: string, socket: WebSocket) => {
      const routed = bridge.sendRequestToExtensionAndWait({ ping: label }, 'probe', 3000, {
        instanceId,
      });
      const request = await nextMessage(socket, 3000, label);
      expect(request.type).toBe('probe');
      socket.send(
        JSON.stringify({ responseToRequestId: request.requestId, payload: { ok: label } }),
      );
      await expect(routed).resolves.toMatchObject({
        ok: label,
        effectiveInstanceId: instanceId,
        fellBack: false,
      });
    };

    await routeTo('first', firstId, first);
    expect(usage.get(firstId)).toBe(1);
    expect(usage.get(secondId) ?? 0).toBe(0);

    await routeTo('second', secondId, second);
    expect(usage.get(secondId)).toBe(1);

    // The most recently used instance is the default for the "background" alias.
    const defaultRouted = bridge.sendRequestToExtensionAndWait({ ping: 'default' }, 'probe', 3000, {
      instanceId: 'background',
    });
    const defaultRequest = await nextMessage(second, 3000, 'default background');
    expect(defaultRequest.type).toBe('probe');
    second.send(
      JSON.stringify({ responseToRequestId: defaultRequest.requestId, payload: { ok: 'default' } }),
    );
    await expect(defaultRouted).resolves.toMatchObject({
      ok: 'default',
      effectiveInstanceId: secondId,
      fellBack: false,
    });
    expect(usage.get(secondId)).toBeGreaterThanOrEqual(2);
    expect(usage.get(firstId)).toBe(1);

    // Stopping one instance keeps the other; stopping all clears the rest.
    await bridge.stopBackgroundBrowsers({ id: firstId });
    expect(bridge.backgroundBrowserStatuses().map((s) => s.instanceId)).toEqual([secondId]);
    await bridge.stopBackgroundBrowsers({ all: true });
    expect(bridge.backgroundBrowserStatuses()).toHaveLength(0);

    first.close();
    second.close();
  });
});

describe('user instance routing', () => {
  function backgroundInfo(instanceId: string) {
    return {
      instanceId,
      alias: instanceId,
      extensionVersion: '2.3.7',
      browserName: 'Chrome',
      browserVersion: '150.0.0.0',
      userAgent: 'Mozilla/5.0 Chrome/150.0.0.0',
      platform: 'Linux',
      os: 'linux',
      arch: 'x86-64',
      language: 'en',
      languages: ['en'],
      incognito: false,
      background: true,
      windowCount: 0,
      focusedWindowId: null,
      tabCount: 0,
      activeTab: null,
      reportedAt: Date.now(),
    };
  }

  test('instanceId "user" rejects when only a background socket is connected', async () => {
    const { bridge, port } = await startHarness(null);
    const ws = connect(port);
    await nextMessage(ws, 3000, 'started');
    ws.send(JSON.stringify({ type: 'client_info', payload: backgroundInfo('bg-only') }));

    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (bridge.listInstances().some((item) => item.instanceId === 'bg-only')) {
          resolve();
          return;
        }
        if (Date.now() - started > 3000) {
          reject(new Error('Timed out waiting for background instance metadata'));
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });

    await expect(
      bridge.sendRequestToExtensionAndWait({}, 'probe', 1000, { instanceId: 'user' }),
    ).rejects.toThrow(/No user browser instance is connected/);
    // No probe frame was forwarded to the background socket.
    await expect(nextMessage(ws, 200)).rejects.toThrow(/Timed out/);
    ws.close();
  });
});

describe('legacy background profile flags', () => {
  function fakeController(options: BackgroundBrowserOptions) {
    let running = false;
    const status = () => ({
      enabled: true,
      running,
      starting: false,
      mode: 'private' as const,
      profileName: null,
      pid: running ? 1 : null,
      devtoolsPort: null,
      browserPath: null,
      extensionPath: null,
      profileDir: null,
      headless: true,
      startedAt: running ? 1 : null,
      lastUsedAt: null,
      lastError: null,
      instanceId: options.instanceId,
      alias: '',
      profileRetained: false,
    });
    return {
      enabled: true,
      ensureStarted: async () => {
        running = true;
        return true;
      },
      markUsed: () => {},
      status,
      stop: async () => {
        running = false;
      },
      dispose: () => {
        running = false;
      },
    };
  }

  test('legacy dirs reach single-instance managed controllers only', async () => {
    const { bridge, port } = await startHarness(null);
    const seen: BackgroundBrowserOptions[] = [];
    bridge.configureBackgroundBrowser(
      {
        enabled: true,
        bridgePort: port,
        token: 'a'.repeat(32),
        profileDir: '/legacy/private',
        regularProfileDir: '/legacy/regular',
      },
      {
        createController: (options) => {
          seen.push(options);
          return fakeController(options);
        },
      },
    );

    await bridge.startBackgroundBrowsers(1, { mode: 'private' });
    expect(seen[0].legacyProfileDir).toBe('/legacy/private');
    expect(seen[0].legacyRegularProfileDir).toBe('/legacy/regular');

    await bridge.startBackgroundBrowsers(2);
    expect(seen[1].legacyProfileDir).toBeUndefined();
    expect(seen[1].legacyRegularProfileDir).toBeUndefined();
    expect(seen[2].legacyProfileDir).toBeUndefined();
  });
});

describe('default routing fail-closed and background-disabled fallback', () => {
  function browserInfo(instanceId: string, background: boolean, windowCount = 1) {
    return {
      instanceId,
      alias: instanceId,
      extensionVersion: '2.3.7',
      browserName: 'Chrome',
      browserVersion: '150.0.0.0',
      userAgent: 'Mozilla/5.0 Chrome/150.0.0.0',
      platform: 'Linux',
      os: 'linux',
      arch: 'x86-64',
      language: 'en',
      languages: ['en'],
      incognito: false,
      background,
      windowCount,
      focusedWindowId: background ? null : 1,
      tabCount: background ? 0 : 1,
      activeTab: null,
      reportedAt: Date.now(),
    };
  }

  async function waitForId(bridge: BridgeHost, instanceId: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (bridge.listInstances().some((item) => item.instanceId === instanceId)) {
          resolve();
          return;
        }
        if (Date.now() - started > 3000) {
          reject(new Error('Timed out waiting for instance metadata'));
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });
  }

  function failingManagerController(record: { starts: number }) {
    return (options: BackgroundBrowserOptions) => {
      let running = false;
      let lastError: string | null = null;
      return {
        enabled: true,
        ensureStarted: async () => {
          record.starts += 1;
          lastError = 'simulated browser launch failure';
          return false;
        },
        markUsed: () => {},
        status: () => ({
          enabled: true,
          running,
          starting: false,
          mode: 'private' as const,
          profileName: null,
          pid: null,
          devtoolsPort: null,
          browserPath: null,
          extensionPath: null,
          profileDir: null,
          headless: true,
          startedAt: null,
          lastUsedAt: null,
          lastError,
          instanceId: options.instanceId,
          alias: options.alias ?? '',
          profileRetained: false,
        }),
        stop: async () => {
          running = false;
        },
        dispose: () => {
          running = false;
        },
      };
    };
  }

  test('omitted instanceId fails closed with actionable hints and sends no request when background cannot start', async () => {
    const { bridge, port } = await startHarness(null);
    const record = { starts: 0 };
    bridge.configureBackgroundBrowser(
      { enabled: true, bridgePort: port, token: 'a'.repeat(32) },
      { createController: failingManagerController(record) },
    );
    const ws = connect(port);
    await nextMessage(ws, 3000, 'user started');
    ws.send(JSON.stringify({ type: 'client_info', payload: browserInfo('user-1', false) }));
    await waitForId(bridge, 'user-1');

    await expect(bridge.sendRequestToExtensionAndWait({ ping: 1 }, 'probe', 1000)).rejects.toThrow(
      /CHROME_MCP_EXTENSION_PATH/,
    );
    await expect(bridge.sendRequestToExtensionAndWait({ ping: 1 }, 'probe', 1000)).rejects.toThrow(
      /CHROME_MCP_BROWSER_PATH|--browser-path/,
    );
    await expect(bridge.sendRequestToExtensionAndWait({ ping: 1 }, 'probe', 1000)).rejects.toThrow(
      /--no-background|CHROME_MCP_BACKGROUND=0/,
    );
    expect(record.starts).toBeGreaterThan(0);
    // No probe frame was forwarded to the connected user browser.
    await expect(nextMessage(ws, 250)).rejects.toThrow(/Timed out/);
    ws.close();
  });

  test('explicit instanceId "user" still routes while background start fails', async () => {
    const { bridge, port } = await startHarness(null);
    const record = { starts: 0 };
    bridge.configureBackgroundBrowser(
      { enabled: true, bridgePort: port, token: 'a'.repeat(32) },
      { createController: failingManagerController(record) },
    );
    const ws = connect(port);
    await nextMessage(ws, 3000, 'user started');
    ws.send(JSON.stringify({ type: 'client_info', payload: browserInfo('user-explicit', false) }));
    await waitForId(bridge, 'user-explicit');

    const routed = bridge.sendRequestToExtensionAndWait({ ping: 'u' }, 'probe', 3000, {
      instanceId: 'user',
    });
    const probe = await nextMessage(ws, 3000, 'explicit user probe');
    expect(probe.type).toBe('probe');
    ws.send(JSON.stringify({ responseToRequestId: probe.requestId, payload: { ok: 'u' } }));
    await expect(routed).resolves.toMatchObject({
      ok: 'u',
      effectiveInstanceId: 'user-explicit',
      fellBack: false,
    });
    expect(record.starts).toBe(0);
    ws.close();
  });

  test('background explicitly disabled falls back to the user browser and reports routing', async () => {
    const { bridge, port } = await startHarness(null);
    const record = { starts: 0 };
    bridge.configureBackgroundBrowser(
      { enabled: false, bridgePort: port, token: 'a'.repeat(32) },
      { createController: failingManagerController(record) },
    );
    const ws = connect(port);
    await nextMessage(ws, 3000, 'user started');
    ws.send(JSON.stringify({ type: 'client_info', payload: browserInfo('user-fallback', false) }));
    await waitForId(bridge, 'user-fallback');

    const routed = bridge.sendRequestToExtensionAndWait({ ping: 'fb' }, 'probe', 3000);
    const probe = await nextMessage(ws, 3000, 'fallback probe');
    expect(probe.type).toBe('probe');
    ws.send(JSON.stringify({ responseToRequestId: probe.requestId, payload: { ok: 'fb' } }));
    await expect(routed).resolves.toMatchObject({
      ok: 'fb',
      effectiveInstanceId: 'user-fallback',
      fellBack: true,
      fallbackReason: 'background-disabled',
    });
    expect(record.starts).toBe(0);
    expect(bridge.getLastResolvedRoute()).toMatchObject({
      effectiveInstanceId: 'user-fallback',
      fellBack: true,
    });
    ws.close();
  });
});

describe('pending request timeout diagnostics', () => {
  test('timeout error includes tool, action, stage and route', async () => {
    const { bridge, port } = await startHarness(null);
    const ws = connect(port);
    await nextMessage(ws, 3000, 'started');
    const info = {
      instanceId: 'diag-1',
      alias: 'diag-1',
      extensionVersion: '2.3.7',
      browserName: 'Chrome',
      browserVersion: '150.0.0.0',
      userAgent: 'Mozilla/5.0 Chrome/150.0.0.0',
      platform: 'Linux',
      os: 'linux',
      arch: 'x86-64',
      language: 'en',
      languages: ['en'],
      incognito: false,
      background: false,
      windowCount: 1,
      focusedWindowId: 1,
      tabCount: 1,
      activeTab: null,
      reportedAt: Date.now(),
    };
    ws.send(JSON.stringify({ type: 'client_info', payload: info }));
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (bridge.listInstances().some((i) => i.instanceId === 'diag-1')) {
          resolve();
          return;
        }
        if (Date.now() - started > 3000) {
          reject(new Error('Timed out waiting for instance metadata'));
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });

    const pending = bridge.sendRequestToExtensionAndWait(
      { name: 'chrome_read_page', args: { action: 'generate', tabId: 1 } },
      'call_tool',
      200,
      { instanceId: 'diag-1' },
    );
    const request = await nextMessage(ws, 3000, 'diagnostic request');
    expect(request.type).toBe('call_tool');
    await expect(pending).rejects.toThrow(
      /stage=awaiting_extension_response, type=call_tool, tool=chrome_read_page, action=generate, effectiveInstanceId=diag-1, fellBack=false/,
    );
    ws.close();
  });
});

describe('stopping instance routing guard', () => {
  test('routed calls to an instance in stopping state are rejected without a frame', async () => {
    const { bridge, port } = await startHarness(null);
    let releaseStop: (() => void) | null = null;
    bridge.configureBackgroundBrowser(
      { enabled: true, bridgePort: port, token: 'a'.repeat(32) },
      {
        createController: (options) => {
          let running = false;
          let starting = false;
          return {
            enabled: true,
            ensureStarted: async () => {
              starting = true;
              await new Promise((resolve) => setImmediate(resolve));
              starting = false;
              running = true;
              return true;
            },
            markUsed: () => {},
            status: () => ({
              enabled: true,
              running,
              starting,
              mode: 'private' as const,
              profileName: null,
              pid: running ? 777 : null,
              devtoolsPort: null,
              browserPath: null,
              extensionPath: null,
              profileDir: null,
              headless: true,
              startedAt: running ? Date.now() : null,
              lastUsedAt: null,
              lastError: null,
              instanceId: options.instanceId,
              alias: options.alias ?? '',
              profileRetained: false,
            }),
            stop: async () => {
              await new Promise<void>((resolve) => {
                releaseStop = resolve;
              });
              running = false;
            },
            dispose: () => {
              running = false;
            },
          };
        },
      },
    );
    const [status] = await bridge.startBackgroundBrowsers(1);
    const id = status.instanceId as string;
    const ws = connect(port);
    await nextMessage(ws, 3000, 'bg started');
    ws.send(
      JSON.stringify({
        type: 'client_info',
        payload: {
          instanceId: id,
          alias: id,
          extensionVersion: '2.3.7',
          browserName: 'Chrome',
          browserVersion: '150.0.0.0',
          userAgent: 'Mozilla/5.0 Chrome/150.0.0.0',
          platform: 'Linux',
          os: 'linux',
          arch: 'x86-64',
          language: 'en',
          languages: ['en'],
          incognito: false,
          background: true,
          windowCount: 0,
          focusedWindowId: null,
          tabCount: 0,
          activeTab: null,
          reportedAt: Date.now(),
        },
      }),
    );
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        if (bridge.listInstances().some((item) => item.instanceId === id)) {
          resolve();
          return;
        }
        if (Date.now() - started > 3000) {
          reject(new Error('Timed out waiting for instance metadata'));
          return;
        }
        setTimeout(tick, 20);
      };
      tick();
    });

    const stopping = bridge.stopBackgroundBrowsers({ id });
    expect(releaseStop).not.toBeNull();
    await expect(
      bridge.sendRequestToExtensionAndWait({ ping: 1 }, 'probe', 1000, { instanceId: id }),
    ).rejects.toThrow(/stopping/);
    await expect(
      bridge.sendRequestToExtensionAndWait({ ping: 2 }, 'probe', 1000, {
        instanceId: 'background',
      }),
    ).rejects.toThrow(/stopping/);
    await expect(bridge.sendRequestToExtensionAndWait({ ping: 3 }, 'probe', 1000)).rejects.toThrow(
      /stopping/,
    );
    await expect(nextMessage(ws, 250)).rejects.toThrow(/Timed out/);
    releaseStop!();
    await stopping;
    ws.close();
  });
});

describe('WebSocket upgrade robustness', () => {
  test('malformed upgrade target gets a 400 and does not crash the hub', async () => {
    const { bridge, port } = await startHarness(null);
    const response = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(
          'GET //[ HTTP/1.1\r\n' +
            'Host: 127.0.0.1\r\n' +
            'Origin: chrome-extension://cdkefhjjhbjddbbgginjcefgiamkkghp\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
            'Sec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      let data = '';
      socket.on('data', (chunk) => {
        data += chunk.toString('latin1');
      });
      socket.on('error', () => {});
      socket.on('close', () => resolve(data));
      socket.setTimeout(3000, () => {
        socket.destroy();
        reject(new Error('timed out waiting for malformed upgrade rejection'));
      });
    });
    expect(response).toContain('400 Bad Request');
    // The server is still accepting valid extension connections.
    const ws = connect(port);
    const started = await nextMessage(ws, 3000, 'post-malformed started');
    expect(started.type).toBe('server_started');
    expect(bridge.isExtensionConnected()).toBe(true);
    ws.close();
  });
});

describe('file_operation response routing', () => {
  test('only the requesting socket receives a requestId response', async () => {
    const { port } = await startHarness(null);
    const first = connect(port);
    await nextMessage(first, 3000, 'first started');
    const second = connect(port);
    await nextMessage(second, 3000, 'second started');

    const requestId = 'file-req-1';
    second.send(
      JSON.stringify({
        type: 'file_operation',
        requestId,
        payload: {
          action: 'prepareFile',
          base64Data: Buffer.from('hello').toString('base64'),
          fileName: 'hello.txt',
        },
      }),
    );
    const response = await nextMessage(second, 3000, 'requester response');
    expect(response.type).toBe('file_operation_response');
    expect(response.responseToRequestId).toBe(requestId);
    expect(response.payload?.success).toBe(true);
    const filePath = response.payload.filePath as string;

    // The standby socket must not receive the requester's response.
    await expect(nextMessage(first, 250)).rejects.toThrow(/Timed out/);

    // Cleanup through the requester as well.
    second.send(
      JSON.stringify({
        type: 'file_operation',
        requestId: 'file-cleanup',
        payload: { action: 'cleanupFile', filePath },
      }),
    );
    const cleaned = await nextMessage(second, 3000, 'cleanup response');
    expect(cleaned.responseToRequestId).toBe('file-cleanup');
    expect(cleaned.payload?.success).toBe(true);
    first.close();
    second.close();
  });
});
