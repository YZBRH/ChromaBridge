// @vitest-environment node
import { createServer, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BRIDGE_AUTH_HUB_LABEL,
  defaultWebToolkitSettings,
  makeProxyChain,
  makeProxyChainHop,
  makeProxyProfile,
  type ProxySettings,
} from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';
import {
  fetchChainPorts,
  getRelayCredential,
  releaseChainRelays,
} from '@/entrypoints/background/toolkit/proxy-chain-sync';
import { registerProxyAuth, setChainPorts } from '@/entrypoints/background/toolkit/proxy';
import { persistToolkitSettings } from '@/entrypoints/background/toolkit/settings';

const { TOKEN } = vi.hoisted(() => ({
  TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
}));

vi.mock('../../entrypoints/background/native-host', () => ({
  getPairingToken: async () => TOKEN,
}));

interface HubPayload {
  ports: Record<string, number>;
  credentials?: Record<string, unknown> | null;
}

interface FakeHub {
  port: number;
  close: () => Promise<void>;
}

function hubProof(nonce: string): string {
  return createHmac('sha256', TOKEN).update(`${BRIDGE_AUTH_HUB_LABEL}\n${nonce}`).digest('hex');
}

async function startHub(getPayload: () => HubPayload): Promise<FakeHub> {
  const server: Server = createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    if (parsed.pathname === '/ping') {
      const nonce = parsed.searchParams.get('nonce') || '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          message: 'pong',
          nonce,
          proof: hubProof(nonce),
        }),
      );
      return;
    }
    if (parsed.pathname === '/internal/proxy-chains') {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const parsedBody = JSON.parse(body || '{}');
        const chains = Array.isArray(parsedBody.chains) ? parsedBody.chains : [];
        const payload = chains.length ? getPayload() : { ports: {}, credentials: {} };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, ...payload }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('hub did not bind');
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function installChromeStorage(hubPort: number): void {
  (globalThis as any).chrome = {
    storage: {
      local: {
        get: vi.fn(async (key: unknown) =>
          key === STORAGE_KEYS.NATIVE_SERVER_PORT
            ? { [STORAGE_KEYS.NATIVE_SERVER_PORT]: hubPort }
            : {},
        ),
        set: vi.fn(async () => undefined),
        remove: vi.fn(async () => undefined),
      },
    },
  };
}

function chainSettings(): ProxySettings {
  const settings = defaultWebToolkitSettings().proxy;
  settings.chains = [
    makeProxyChain({
      id: 'chain_a',
      name: 'chain',
      hops: [makeProxyChainHop({ type: 'http', host: 'hop.test', port: 8080 })],
    }),
  ];
  return settings;
}

const hubs: FakeHub[] = [];

afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  vi.restoreAllMocks();
});

describe('relay credential sync', () => {
  it('stores credentials keyed by the exact relay port and clears on release', async () => {
    const hub = await startHub(() => ({
      ports: { chain_a: 43111 },
      credentials: {
        chain_a: { username: 'relay-user-a', password: 'relay-pass-a', authorization: 'Basic x' },
      },
    }));
    hubs.push(hub);
    installChromeStorage(hub.port);

    const result = await fetchChainPorts(chainSettings(), true);
    expect(result.ports.get('chain_a')).toBe(43111);
    expect(getRelayCredential('127.0.0.1', 43111)).toEqual({
      username: 'relay-user-a',
      password: 'relay-pass-a',
    });
    // Other hosts and ports never resolve to a relay credential.
    expect(getRelayCredential('127.0.0.2', 43111)).toBeNull();
    expect(getRelayCredential('localhost', 43111)).toBeNull();
    expect(getRelayCredential('example.test', 43111)).toBeNull();
    expect(getRelayCredential('127.0.0.1', 43112)).toBeNull();
    expect(getRelayCredential('127.0.0.1', undefined)).toBeNull();

    await releaseChainRelays();
    expect(getRelayCredential('127.0.0.1', 43111)).toBeNull();
  });

  it('replaces the cache on resync and fails closed for missing or malformed credentials', async () => {
    let payload: HubPayload = {
      ports: { chain_a: 43121 },
      credentials: { chain_a: { username: 'old-user', password: 'old-pass' } },
    };
    const hub = await startHub(() => payload);
    hubs.push(hub);
    installChromeStorage(hub.port);

    const settings = chainSettings();
    await fetchChainPorts(settings, true);
    expect(getRelayCredential('127.0.0.1', 43121)).toEqual({
      username: 'old-user',
      password: 'old-pass',
    });

    payload = {
      ports: { chain_a: 43122 },
      credentials: { chain_a: { username: 'new-user', password: 'new-pass' } },
    };
    await fetchChainPorts(settings, true);
    expect(getRelayCredential('127.0.0.1', 43121)).toBeNull();
    expect(getRelayCredential('127.0.0.1', 43122)).toEqual({
      username: 'new-user',
      password: 'new-pass',
    });

    // Legacy hub (ports only) clears the credential cache.
    payload = { ports: { chain_a: 43122 } };
    await fetchChainPorts(settings, true);
    expect(getRelayCredential('127.0.0.1', 43122)).toBeNull();

    // Malformed credentials are ignored.
    payload = {
      ports: { chain_a: 43123 },
      credentials: { chain_a: { username: '', password: 'p' } },
    };
    await fetchChainPorts(settings, true);
    expect(getRelayCredential('127.0.0.1', 43123)).toBeNull();
  });

  it('bounds the credential cache size', async () => {
    const ports: Record<string, number> = {};
    const credentials: Record<string, unknown> = {};
    for (let index = 0; index < 150; index += 1) {
      ports[`c${index}`] = 44000 + index;
      credentials[`c${index}`] = { username: `u${index}`, password: `p${index}` };
    }
    const hub = await startHub(() => ({ ports, credentials }));
    hubs.push(hub);
    installChromeStorage(hub.port);

    const result = await fetchChainPorts(chainSettings(), true);
    expect(result.ports.size).toBe(128);
    expect(getRelayCredential('127.0.0.1', 44000)).not.toBeNull();
    expect(getRelayCredential('127.0.0.1', 44127)).not.toBeNull();
    expect(getRelayCredential('127.0.0.1', 44128)).toBeNull();
  });
});

describe('onAuthRequired relay credentials', () => {
  it('answers only the exact relay host:port and preserves profile auth', async () => {
    const relayPort = 43210;
    const hub = await startHub(() => ({
      ports: { chain_a: relayPort },
      credentials: { chain_a: { username: 'relay-user', password: 'relay-pass' } },
    }));
    hubs.push(hub);

    let authListener: ((details: any, callback: (response: any) => void) => void) | undefined;
    const addListener = vi.fn((fn: typeof authListener) => {
      authListener = fn;
    });
    const proxyConfig = {
      mode: 'fixed_servers',
      rules: {
        singleProxy: { scheme: 'http', host: '127.0.0.1', port: relayPort },
        bypassList: ['localhost', '127.0.0.1', '::1'],
      },
    };
    (globalThis as any).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: unknown) =>
            key === STORAGE_KEYS.NATIVE_SERVER_PORT
              ? { [STORAGE_KEYS.NATIVE_SERVER_PORT]: hub.port }
              : {},
          ),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
        },
      },
      proxy: {
        settings: {
          get: vi.fn(async () => ({
            levelOfControl: 'controlled_by_this_extension',
            value: proxyConfig,
          })),
        },
      },
      webRequest: {
        onAuthRequired: { addListener },
      },
    };

    const settings = defaultWebToolkitSettings();
    settings.proxy.enabled = true;
    settings.proxy.profiles = [
      makeProxyProfile({
        id: 'p_profile',
        name: 'profile',
        type: 'http',
        host: 'profile.test',
        port: 8080,
        username: 'profile-user',
        password: 'profile-pass',
      }),
    ];
    settings.proxy.activeProfileId = 'p_profile';
    settings.proxy.chains = chainSettings().chains;
    await persistToolkitSettings(settings);

    await fetchChainPorts(settings.proxy, true);
    setChainPorts(new Map([['chain_a', relayPort]]));
    registerProxyAuth();
    expect(addListener).toHaveBeenCalledTimes(1);
    expect(authListener).toBeTypeOf('function');

    const ask = (details: any): Promise<any> =>
      new Promise((resolve) => {
        authListener?.(details, resolve);
      });
    const challenge = (host: string, port: number | undefined, isProxy = true) => ({
      isProxy,
      url: 'https://target.test/',
      requestId: '1',
      challenger: port === undefined ? { host } : { host, port },
    });

    await expect(ask(challenge('127.0.0.1', relayPort))).resolves.toEqual({
      authCredentials: { username: 'relay-user', password: 'relay-pass' },
    });
    // Wrong host, wrong port, missing port, and non-proxy challenges get nothing.
    for (const details of [
      challenge('127.0.0.2', relayPort),
      challenge('localhost', relayPort),
      challenge('127.0.0.1', relayPort + 1),
      challenge('127.0.0.1', undefined),
      challenge('127.0.0.1', relayPort, false),
    ]) {
      const response = await ask(details);
      expect(response.authCredentials).toBeUndefined();
    }
    // Existing profile auth still answers its own host:port.
    await expect(ask(challenge('profile.test', 8080))).resolves.toEqual({
      authCredentials: { username: 'profile-user', password: 'profile-pass' },
    });

    // Once the relay credential cache is cleared the challenge gets no credentials.
    await releaseChainRelays();
    const afterRelease = await ask(challenge('127.0.0.1', relayPort));
    expect(afterRelease.authCredentials).toBeUndefined();
  });
});
