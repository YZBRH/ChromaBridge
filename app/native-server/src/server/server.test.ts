import { describe, expect, test, afterAll, beforeAll } from '@jest/globals';
import supertest from 'supertest';
import Server, { isCorsOriginAllowed, Server as ServerClass } from './index';
import { ProxyChainRelay } from '../proxy-chain';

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
    expect(isCorsOriginAllowed('chrome-extension://abcdefghijklmnop')).toBe(true);
    expect(isCorsOriginAllowed('moz-extension://abcdefghijklmnop')).toBe(true);

    // Prefix lookalike, other loopback ports, opaque null and junk are denied.
    expect(isCorsOriginAllowed('http://127.0.0.1.attacker.example')).toBe(false);
    expect(isCorsOriginAllowed('http://127.0.0.1:8080')).toBe(false);
    expect(isCorsOriginAllowed('https://127.0.0.1')).toBe(false);
    expect(isCorsOriginAllowed('null')).toBe(false);
    expect(isCorsOriginAllowed('not-an-origin')).toBe(false);
  });

  test('reflects only the exact loopback origin', async () => {
    const good = await supertest(Server.getInstance().server)
      .get('/ping')
      .set('Origin', 'http://127.0.0.1');
    expect(good.headers['access-control-allow-origin']).toBe('http://127.0.0.1');

    for (const origin of ['http://127.0.0.1.attacker.example', 'null']) {
      const bad = await supertest(Server.getInstance().server).get('/ping').set('Origin', origin);
      expect(bad.headers['access-control-allow-origin']).toBeUndefined();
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
