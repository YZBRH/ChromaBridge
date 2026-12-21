import http from 'node:http';
import net from 'node:net';
import { ProxyChainRelay, setChainHopTimeoutForTests } from '../src/proxy-chain';

/**
 * Close a server and every socket it accepted, then unref the handle.
 *
 * `server.close()` alone only stops new connections; sockets that are still
 * connected (e.g. the silent hop that intentionally never answers) keep the
 * handle alive and make Jest print "did not exit" / report a TCPWRAP leak.
 */
function closeServer(server: net.Server): void {
  (server as net.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
  server.close();
  server.unref();
}

/** Minimal HTTP proxy that only implements CONNECT (enough for chaining). */
function startConnectProxy(): Promise<{ port: number; close: () => void }> {
  const server = net.createServer((client) => {
    let buffer = '';
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      client.off('data', onData);
      const line = buffer.split('\r\n')[0] ?? '';
      const match = /^CONNECT ([^\s]+):(\d+)/.exec(line);
      if (!match) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      const upstream = net.connect(Number(match[2]), match[1], () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        const rest = buffer.slice(end + 4);
        if (rest) upstream.write(Buffer.from(rest, 'latin1'));
        client.pipe(upstream);
        upstream.pipe(client);
      });
      upstream.on('error', () => client.destroy());
      client.on('error', () => upstream.destroy());
    };
    client.on('data', onData);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address ? address.port : 0,
        close: () => closeServer(server),
      });
    });
  });
}

function startTarget(): Promise<{ port: number; close: () => void }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(`ok:${req.url}`);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address ? address.port : 0,
        close: () => closeServer(server),
      });
    });
  });
}

function startSilentTcp(): Promise<{ port: number; close: () => void }> {
  const server = net.createServer((socket) => {
    // Accept but never answer the CONNECT request. Keep the socket referenced
    // only through the server so closeServer() can destroy it.
    socket.unref();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: typeof address === 'object' && address ? address.port : 0,
        close: () => closeServer(server),
      });
    });
  });
}

describe('ProxyChainRelay', () => {
  it('fails a hung hop with 502 instead of waiting forever', async () => {
    const silent = await startSilentTcp();
    const relay = new ProxyChainRelay({ requireAuth: false });
    setChainHopTimeoutForTests(400);
    try {
      const ports = await relay.sync([
        {
          id: 'chain-hung',
          hops: [
            { type: 'http', host: '127.0.0.1', port: silent.port },
            { type: 'http', host: '127.0.0.1', port: silent.port },
          ],
        },
      ]);
      const status = await new Promise<number>((resolve, reject) => {
        const request = http.request({
          host: '127.0.0.1',
          port: ports['chain-hung'],
          method: 'CONNECT',
          path: 'example.test:443',
        });
        request.on('connect', (res) => {
          resolve(res.statusCode || 0);
          res.socket?.destroy();
        });
        request.on('error', reject);
        request.end();
      });
      expect(status).toBe(502);
    } finally {
      setChainHopTimeoutForTests(10_000);
      relay.close();
      silent.close();
    }
  });

  it('tunnels plain HTTP through two CONNECT hops', async () => {
    const target = await startTarget();
    const hop1 = await startConnectProxy();
    const hop2 = await startConnectProxy();
    const relay = new ProxyChainRelay({ requireAuth: false });
    let ports: Record<string, number> = {};
    try {
      ports = await relay.sync([
        {
          id: 'chain-a',
          hops: [
            { type: 'http', host: '127.0.0.1', port: hop1.port },
            { type: 'http', host: '127.0.0.1', port: hop2.port },
          ],
        },
      ]);
      expect(ports['chain-a']).toBeGreaterThan(0);
      const body = await new Promise<string>((resolve, reject) => {
        const request = http.request(
          {
            host: '127.0.0.1',
            port: ports['chain-a'],
            method: 'GET',
            path: `http://127.0.0.1:${target.port}/hello`,
            headers: { host: `127.0.0.1:${target.port}` },
          },
          (response) => {
            let text = '';
            response.on('data', (chunk) => (text += chunk));
            response.on('end', () => resolve(text));
          },
        );
        request.on('error', reject);
        request.end();
      });
      expect(body).toBe('ok:/hello');
    } finally {
      relay.close();
      target.close();
      hop1.close();
      hop2.close();
    }
  });

  it('closes a relay and reports ports per chain', async () => {
    const hop = await startConnectProxy();
    const relay = new ProxyChainRelay({ requireAuth: false });
    try {
      const ports = await relay.sync([
        { id: 'a', hops: [{ type: 'http', host: '127.0.0.1', port: hop.port }] },
      ]);
      expect(ports.a).toBeGreaterThan(0);
      const second = await relay.sync([]);
      expect(second).toEqual({});
    } finally {
      relay.close();
      hop.close();
    }
  });

  it('requires per-relay Proxy-Authorization when auth is enabled', async () => {
    const target = await startTarget();
    const hop = await startConnectProxy();
    const relay = new ProxyChainRelay({ requireAuth: true });
    try {
      const result = await relay.syncWithCredentials([
        {
          id: 'auth-chain',
          hops: [{ type: 'http', host: '127.0.0.1', port: hop.port }],
        },
      ]);
      const port = result.ports['auth-chain'];
      const credential = result.credentials['auth-chain'];
      expect(port).toBeGreaterThan(0);
      expect(credential).toBeTruthy();
      expect(credential.authorization).toMatch(/^Basic /);
      expect(relay.getCredential('auth-chain')).toEqual(credential);

      // HTTP request without Proxy-Authorization gets a clear 407.
      const unauthStatus = await new Promise<{ status: number; body: string; challenge?: string }>(
        (resolve, reject) => {
          const request = http.request(
            {
              host: '127.0.0.1',
              port,
              method: 'GET',
              path: `http://127.0.0.1:${target.port}/denied`,
              headers: { host: `127.0.0.1:${target.port}` },
            },
            (response) => {
              let body = '';
              response.on('data', (chunk) => (body += chunk));
              response.on('end', () =>
                resolve({
                  status: response.statusCode || 0,
                  body,
                  challenge: String(response.headers['proxy-authenticate'] || ''),
                }),
              );
            },
          );
          request.on('error', reject);
          request.end();
        },
      );
      expect(unauthStatus.status).toBe(407);
      expect(unauthStatus.challenge).toMatch(/Basic realm="chrome-mcp-relay"/);
      expect(unauthStatus.body).toMatch(/Proxy-Authorization/);

      // CONNECT without credentials is rejected with 407.
      const connectStatus = await new Promise<number>((resolve, reject) => {
        const request = http.request({
          host: '127.0.0.1',
          port,
          method: 'CONNECT',
          path: 'example.test:443',
        });
        request.on('connect', (res) => {
          resolve(res.statusCode || 0);
          res.socket?.destroy();
        });
        request.on('error', reject);
        request.end();
      });
      expect(connectStatus).toBe(407);

      // Correct per-relay header succeeds.
      const body = await new Promise<string>((resolve, reject) => {
        const request = http.request(
          {
            host: '127.0.0.1',
            port,
            method: 'GET',
            path: `http://127.0.0.1:${target.port}/allowed`,
            headers: {
              host: `127.0.0.1:${target.port}`,
              'Proxy-Authorization': credential.authorization,
            },
          },
          (response) => {
            let text = '';
            response.on('data', (chunk) => (text += chunk));
            response.on('end', () => resolve(text));
          },
        );
        request.on('error', reject);
        request.end();
      });
      expect(body).toBe('ok:/allowed');
    } finally {
      relay.close();
      target.close();
      hop.close();
    }
  });

  it('uses a distinct random credential per relay', async () => {
    const hop = await startConnectProxy();
    const relay = new ProxyChainRelay({ requireAuth: true });
    try {
      const result = await relay.syncWithCredentials([
        { id: 'a', hops: [{ type: 'http', host: '127.0.0.1', port: hop.port }] },
        { id: 'b', hops: [{ type: 'http', host: '127.0.0.1', port: hop.port }] },
      ]);
      expect(result.credentials.a.authorization).not.toBe(result.credentials.b.authorization);
    } finally {
      relay.close();
      hop.close();
    }
  });

  it('requires per-relay auth by default when the env opt-out is unset', async () => {
    const hop = await startConnectProxy();
    const previous = process.env.CHROME_MCP_PROXY_RELAY_AUTH;
    delete process.env.CHROME_MCP_PROXY_RELAY_AUTH;
    const relay = new ProxyChainRelay();
    try {
      const result = await relay.syncWithCredentials([
        { id: 'default-auth', hops: [{ type: 'http', host: '127.0.0.1', port: hop.port }] },
      ]);
      const port = result.ports['default-auth'];
      expect(port).toBeGreaterThan(0);
      const credential = result.credentials['default-auth'];
      expect(credential).toMatchObject({
        username: expect.stringMatching(/^relay-/),
        authorization: expect.stringMatching(/^Basic /),
      });
      expect(credential.password).toBeTruthy();
      expect(relay.getCredential('default-auth')).toEqual(credential);

      // An unauthenticated request to the default relay is challenged.
      const status = await new Promise<number>((resolve, reject) => {
        const request = http.request(
          {
            host: '127.0.0.1',
            port,
            method: 'GET',
            path: 'http://127.0.0.1:1/blocked',
          },
          (response) => resolve(response.statusCode || 0),
        );
        request.on('error', reject);
        request.end();
      });
      expect(status).toBe(407);
    } finally {
      if (previous === undefined) delete process.env.CHROME_MCP_PROXY_RELAY_AUTH;
      else process.env.CHROME_MCP_PROXY_RELAY_AUTH = previous;
      relay.close();
      hop.close();
    }
  });

  it('allows CHROME_MCP_PROXY_RELAY_AUTH=0/false to opt out, with explicit options winning', async () => {
    const hop = await startConnectProxy();
    const previous = process.env.CHROME_MCP_PROXY_RELAY_AUTH;
    const chain = {
      id: 'env-opt-out',
      hops: [{ type: 'http' as const, host: '127.0.0.1', port: hop.port }],
    };
    const relays: ProxyChainRelay[] = [];
    try {
      for (const value of ['0', 'false']) {
        process.env.CHROME_MCP_PROXY_RELAY_AUTH = value;
        const disabled = new ProxyChainRelay();
        relays.push(disabled);
        const result = await disabled.syncWithCredentials([chain]);
        expect(result.credentials).toEqual({});
        expect(disabled.getCredential(chain.id)).toBeNull();
      }

      // Explicit requireAuth: true overrides an env opt-out.
      process.env.CHROME_MCP_PROXY_RELAY_AUTH = '0';
      const forced = new ProxyChainRelay({ requireAuth: true });
      relays.push(forced);
      const forcedResult = await forced.syncWithCredentials([chain]);
      expect(forcedResult.credentials[chain.id]).toBeTruthy();

      // Explicit requireAuth: false overrides the default/enabling env.
      process.env.CHROME_MCP_PROXY_RELAY_AUTH = '1';
      const explicitOff = new ProxyChainRelay({ requireAuth: false });
      relays.push(explicitOff);
      const offResult = await explicitOff.syncWithCredentials([chain]);
      expect(offResult.credentials).toEqual({});
    } finally {
      if (previous === undefined) delete process.env.CHROME_MCP_PROXY_RELAY_AUTH;
      else process.env.CHROME_MCP_PROXY_RELAY_AUTH = previous;
      for (const relay of relays) relay.close();
      hop.close();
    }
  });
});
