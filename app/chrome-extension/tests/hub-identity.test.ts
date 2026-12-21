// @vitest-environment node
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_AUTH_HUB_LABEL } from 'chromabridge-shared';
import {
  fetchInternal,
  HubIdentityError,
  verifyHubIdentity,
} from '../entrypoints/background/toolkit/hub-identity';

const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

interface RecordedRequest {
  url: string;
  authorization?: string;
}

interface FakeHub {
  port: number;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

function hubProof(nonce: string, token = TOKEN): string {
  return createHmac('sha256', token).update(`${BRIDGE_AUTH_HUB_LABEL}\n${nonce}`).digest('hex');
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return address.port;
}

async function startHub(options: { prove: boolean }): Promise<FakeHub> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res) => {
    const url = req.url || '/';
    requests.push({
      url,
      authorization:
        typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
    });
    const parsed = new URL(url, 'http://127.0.0.1');
    if (parsed.pathname === '/ping') {
      const nonce = parsed.searchParams.get('nonce') || '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          message: 'pong',
          nonce,
          proof: options.prove ? hubProof(nonce) : 'deadbeef',
        }),
      );
      return;
    }
    if (parsed.pathname.startsWith('/internal/')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, ports: { chain: 23456 } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const port = await listen(server);
  return {
    port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const hubs: FakeHub[] = [];

afterEach(async () => {
  while (hubs.length) await hubs.pop()!.close();
  vi.restoreAllMocks();
});

describe('hub identity verification', () => {
  it('accepts a proof from the process that knows the pairing token', async () => {
    const hub = await startHub({ prove: true });
    hubs.push(hub);
    await expect(verifyHubIdentity(hub.port, TOKEN)).resolves.toBe(true);
  });

  it('rejects a hub that cannot produce the HMAC proof', async () => {
    const hub = await startHub({ prove: false });
    hubs.push(hub);
    await expect(verifyHubIdentity(hub.port, TOKEN)).resolves.toBe(false);
    await expect(verifyHubIdentity(hub.port, 'ffffffffffffffffffffffffffffffff')).resolves.toBe(
      false,
    );
  });

  it('sends the bearer token only after the proof succeeds', async () => {
    const hub = await startHub({ prove: true });
    hubs.push(hub);
    const response = await fetchInternal(hub.port, TOKEN, '/internal/proxy-chains', {
      chains: [],
    });
    expect(response.ok).toBe(true);
    const internal = hub.requests.filter((request) => request.url.startsWith('/internal/'));
    expect(internal).toHaveLength(1);
    expect(internal[0].authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('withholds the token entirely when the hub cannot prove identity', async () => {
    const hub = await startHub({ prove: false });
    hubs.push(hub);
    const logs: unknown[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args) => logs.push(args));
    vi.spyOn(console, 'error').mockImplementation((...args) => logs.push(args));

    await expect(
      fetchInternal(hub.port, TOKEN, '/internal/proxy-chains', { chains: [] }),
    ).rejects.toBeInstanceOf(HubIdentityError);

    // The probe is the only request; no Authorization header ever reached the
    // unverified peer, and the token never appeared in logs.
    expect(hub.requests.some((request) => request.url.startsWith('/internal/'))).toBe(false);
    expect(hub.requests.every((request) => request.authorization === undefined)).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
  });
});
