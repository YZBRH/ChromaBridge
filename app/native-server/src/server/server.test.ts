import { describe, expect, test, afterAll, beforeAll } from '@jest/globals';
import http from 'node:http';
import supertest from 'supertest';
import Server, { isCorsOriginAllowed, Server as ServerClass } from './index';
import { ProxyChainRelay } from '../proxy-chain';
import { RELEASE_EXTENSION_ID } from '../constant';

describe('服务器测试', () => {
  // 启动服务器测试实例
  beforeAll(async () => {
    await Server.getInstance().ready();
  });

  // 关闭服务器
  afterAll(async () => {
    await Server.stop();
  });

  test('GET /ping 应返回正确响应', async () => {
    const response = await supertest(Server.getInstance().server)
      .get('/ping')
      .expect(200)
      .expect('Content-Type', /json/);

    expect(response.body).toEqual({
      status: 'ok',
      message: 'pong',
    });
  });
});

describe('CORS origin allowlist', () => {
  test('compares hostname and port exactly and rejects lookalikes/null', () => {
    expect(isCorsOriginAllowed(undefined)).toBe(true);
    expect(isCorsOriginAllowed('')).toBe(true);
    expect(isCorsOriginAllowed('http://127.0.0.1')).toBe(true);
    expect(isCorsOriginAllowed(`chrome-extension://${RELEASE_EXTENSION_ID}`)).toBe(true);

    // Arbitrary extension ids and Firefox origins are not accepted by default.
    expect(isCorsOriginAllowed('chrome-extension://abcdefghijklmnop')).toBe(false);
    expect(isCorsOriginAllowed('moz-extension://abcdefghijklmnop')).toBe(false);

    // Extra dev extension ids are opt-in only.
    expect(
      isCorsOriginAllowed('chrome-extension://dev-extension-id', {
        allowedExtensionIds: ['dev-extension-id'],
      }),
    ).toBe(true);
    expect(
      isCorsOriginAllowed('chrome-extension://dev-extension-id', {
        allowedExtensionIds: ['chrome-extension://dev-extension-id'],
      }),
    ).toBe(true);
    expect(
      isCorsOriginAllowed('chrome-extension://other-extension', {
        allowedExtensionIds: ['dev-extension-id'],
      }),
    ).toBe(false);
    expect(
      isCorsOriginAllowed('chrome-extension://anything', { allowAnyExtensionOrigin: true }),
    ).toBe(true);
    expect(isCorsOriginAllowed('moz-extension://anything', { allowAnyExtensionOrigin: true })).toBe(
      false,
    );

    // Prefix lookalike, other loopback ports, opaque null and junk are denied.
    expect(isCorsOriginAllowed('http://127.0.0.1.attacker.example')).toBe(false);
    expect(isCorsOriginAllowed('http://127.0.0.1:8080')).toBe(false);
    expect(isCorsOriginAllowed('https://127.0.0.1')).toBe(false);
    expect(isCorsOriginAllowed('null')).toBe(false);
    expect(isCorsOriginAllowed('not-an-origin')).toBe(false);
  });

  test('reflects only the exact loopback or configured release origin', async () => {
    const good = await supertest(Server.getInstance().server)
      .get('/ping')
      .set('Origin', 'http://127.0.0.1');
    expect(good.headers['access-control-allow-origin']).toBe('http://127.0.0.1');

    const release = await supertest(Server.getInstance().server)
      .get('/ping')
      .set('Origin', `chrome-extension://${RELEASE_EXTENSION_ID}`);
    expect(release.headers['access-control-allow-origin']).toBe(
      `chrome-extension://${RELEASE_EXTENSION_ID}`,
    );

    for (const origin of [
      'http://127.0.0.1.attacker.example',
      'null',
      'chrome-extension://abcdefghijklmnop',
    ]) {
      const bad = await supertest(Server.getInstance().server).get('/ping').set('Origin', origin);
      expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    }
  });

  test('configureCors lets a development extension id use the HTTP surface', async () => {
    const instance = new ServerClass();
    instance.configureCors({ allowedExtensionIds: ['chrome-extension://dev-extension-id'] });
    await instance.getInstance().ready();
    try {
      const allowed = await supertest(instance.getInstance().server)
        .get('/ping')
        .set('Origin', 'chrome-extension://dev-extension-id');
      expect(allowed.headers['access-control-allow-origin']).toBe(
        'chrome-extension://dev-extension-id',
      );

      const denied = await supertest(instance.getInstance().server)
        .get('/ping')
        .set('Origin', 'chrome-extension://other-extension-id');
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await instance.getInstance().close();
    }
  });
});

describe('extension diagnostic route auth', () => {
  test('/ask-extension requires the pairing token when auth is enabled', async () => {
    const fakeBridge = {
      isAuthEnabled: () => true,
      verifyToken: (token: string | undefined) => token === 'good-token',
      createHubProof: () => null,
      sendRequestToExtensionAndWait: async () => {
        throw new Error('should not be called');
      },
    };
    Server.setBridgeHost(fakeBridge as any);
    try {
      await supertest(Server.getInstance().server)
        .get('/ask-extension')
        .expect(401)
        .expect((response) => {
          expect(response.body.error).toMatch(/pairing token/i);
        });

      // With a valid token the handler runs; the server is not started in this
      // suite, so it reports SERVER_NOT_RUNNING rather than reaching the bridge.
      await supertest(Server.getInstance().server)
        .get('/ask-extension')
        .set('Authorization', 'Bearer good-token')
        .expect(500)
        .expect((response) => {
          expect(response.body.error).toMatch(/not actively running/i);
        });
    } finally {
      Server.setBridgeHost(null as any);
    }
  });
});

describe('SSE transport routes', () => {
  async function startTestServer(): Promise<{ instance: ServerClass; port: number }> {
    const instance = new ServerClass();
    await instance.getInstance().ready();
    const address = await instance.getInstance().listen({ port: 0, host: '127.0.0.1' });
    const port = Number(new URL(address).port);
    return { instance, port };
  }

  function openSse(port: number): Promise<{
    req: http.ClientRequest;
    res: http.IncomingMessage;
    sessionId: string;
    readEvent: (predicate: (text: string) => boolean, timeoutMs?: number) => Promise<string>;
  }> {
    return new Promise((resolve, reject) => {
      const req = http.get(
        {
          host: '127.0.0.1',
          port,
          path: '/sse',
          headers: { Accept: 'text/event-stream' },
        },
        (res) => {
          let buffered = '';
          const waiters: Array<{
            predicate: (text: string) => boolean;
            resolve: (text: string) => void;
            reject: (error: Error) => void;
            timer: NodeJS.Timeout;
          }> = [];

          const flush = () => {
            for (let i = 0; i < waiters.length; i++) {
              if (waiters[i].predicate(buffered)) {
                const waiter = waiters.splice(i, 1)[0];
                clearTimeout(waiter.timer);
                waiter.resolve(buffered);
                i -= 1;
              }
            }
          };

          const onData = (chunk: Buffer | string) => {
            buffered += chunk.toString();
            flush();
          };
          res.on('data', onData);
          res.on('error', (error) => {
            for (const waiter of waiters.splice(0)) {
              clearTimeout(waiter.timer);
              waiter.reject(error);
            }
          });

          const readEvent = (predicate: (text: string) => boolean, timeoutMs = 3000) =>
            new Promise<string>((resPromise, rejPromise) => {
              if (predicate(buffered)) {
                resPromise(buffered);
                return;
              }
              const timer = setTimeout(() => {
                const index = waiters.findIndex((w) => w.timer === timer);
                if (index >= 0) waiters.splice(index, 1);
                rejPromise(new Error(`Timed out waiting for SSE event. Buffer: ${buffered}`));
              }, timeoutMs);
              waiters.push({ predicate, resolve: resPromise, reject: rejPromise, timer });
            });

          const endpointMatch = buffered.match(
            /event: endpoint\ndata: \/messages\?sessionId=([^\r\n]+)/,
          );
          if (endpointMatch) {
            resolve({ req, res, sessionId: endpointMatch[1], readEvent });
            return;
          }
          readEvent((text) => /event: endpoint\ndata: \/messages\?sessionId=/.test(text))
            .then((text) => {
              const match = text.match(/event: endpoint\ndata: \/messages\?sessionId=([^\r\n]+)/);
              resolve({ req, res, sessionId: match ? match[1] : '', readEvent });
            })
            .catch(reject);
        },
      );
      req.on('error', reject);
      req.setTimeout(5000, () => {
        req.destroy(new Error('SSE connection timed out'));
      });
    });
  }

  function postMessages(
    port: number,
    sessionId: string,
    body: unknown,
  ): Promise<{ status: number; body: string }> {
    return new Promise((resolve, reject) => {
      const payload = JSON.stringify(body);
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: `/messages?sessionId=${encodeURIComponent(sessionId)}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            Accept: 'application/json, text/event-stream',
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        },
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  }

  test('GET /sse streams the endpoint event once without header errors', async () => {
    const { instance, port } = await startTestServer();
    let sse: Awaited<ReturnType<typeof openSse>> | undefined;
    try {
      sse = await openSse(port);
      expect(sse.res.statusCode).toBe(200);
      expect(sse.res.headers['content-type']).toContain('text/event-stream');
      expect(sse.sessionId).toMatch(/^[0-9a-f-]{8,}$/i);
    } finally {
      sse?.req.destroy();
      sse?.res.destroy();
      await instance.getInstance().close();
    }
  });

  test('POST /messages accepts a JSON-RPC message and returns 202 without double send', async () => {
    const { instance, port } = await startTestServer();
    let sse: Awaited<ReturnType<typeof openSse>> | undefined;
    try {
      sse = await openSse(port);
      const response = await postMessages(port, sse.sessionId, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' },
        },
      });
      expect(response.status).toBe(202);
      expect(response.body).toBe('Accepted');

      // The transport should also deliver the initialize result over SSE.
      const eventText = await sse.readEvent((text) => text.includes('"result"'));
      expect(eventText).toContain('"protocolVersion"');
    } finally {
      sse?.req.destroy();
      sse?.res.destroy();
      await instance.getInstance().close();
    }
  });
});

describe('/internal/proxy-chains relay credentials', () => {
  const fakeBridge = {
    isAuthEnabled: () => true,
    verifyToken: (token: string | undefined) => token === 'good-token',
    createHubProof: () => null,
  };

  async function exerciseRoute(relay?: ProxyChainRelay) {
    const instance = new ServerClass(relay);
    await instance.getInstance().ready();
    instance.setBridgeHost(fakeBridge as any);
    const server = instance.getInstance().server;
    try {
      const chains = [{ id: 'chain-auth', hops: [{ type: 'http', host: '127.0.0.1', port: 1 }] }];
      const response = await supertest(server)
        .post('/internal/proxy-chains')
        .set('Authorization', 'Bearer good-token')
        .send({ chains });
      const released = await supertest(server)
        .post('/internal/proxy-chains')
        .set('Authorization', 'Bearer good-token')
        .send({ chains: [] });
      return { response, body: response.body, released: released.body };
    } finally {
      await instance.getInstance().close();
    }
  }

  test('returns per-relay credentials by default and releases them with the relays', async () => {
    const { response, body, released } = await exerciseRoute();
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.ports['chain-auth']).toBeGreaterThan(0);
    const credential = body.credentials['chain-auth'];
    expect(credential.username).toMatch(/^relay-/);
    expect(credential.password).toBeTruthy();
    expect(credential.authorization).toBe(
      `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`,
    );
    expect(released).toEqual({ success: true, ports: {}, credentials: {} });
  });

  test('returns an empty credentials map when relay auth is opted out', async () => {
    const { response, body } = await exerciseRoute(new ProxyChainRelay({ requireAuth: false }));
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.ports['chain-auth']).toBeGreaterThan(0);
    expect(body.credentials).toEqual({});
  });

  test('still rejects requests without the pairing token', async () => {
    const instance = new ServerClass();
    await instance.getInstance().ready();
    instance.setBridgeHost(fakeBridge as any);
    try {
      const response = await supertest(instance.getInstance().server)
        .post('/internal/proxy-chains')
        .send({ chains: [] });
      expect(response.status).toBe(401);
    } finally {
      await instance.getInstance().close();
    }
  });
});
