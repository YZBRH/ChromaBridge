/**
 * Local chained-proxy relay.
 *
 * Chrome supports exactly one proxy hop per connection, so a "proxy chain" is
 * implemented here: the extension asks the bridge for a local relay port per
 * chain, and Chrome routes matching traffic through that relay. Each incoming
 * connection is tunnelled hop by hop (HTTP/HTTPS CONNECT or SOCKS4/5) and then
 * piped to the target.
 */
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { once } from 'node:events';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export type ChainHopType = 'http' | 'https' | 'socks4' | 'socks5';

export interface ChainHop {
  type: ChainHopType;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

export interface ChainDefinition {
  id: string;
  hops: ChainHop[];
}

export interface RelayCredential {
  username: string;
  /** Random per-relay password. */
  password: string;
  /** Full `Basic ...` header value the client must send. */
  authorization: string;
}

export interface ProxyChainRelayOptions {
  /**
   * Require a per-relay `Proxy-Authorization` credential on every connection.
   * Enabled by default: the bridge route returns credentials and the extension
   * supplies them via chrome.webRequest.onAuthRequired. Set explicitly to
   * false, or set CHROME_MCP_PROXY_RELAY_AUTH=0/false, to opt out for legacy
   * extensions. Explicit options always take precedence over the environment.
   */
  requireAuth?: boolean;
  /** Alias for `requireAuth`. */
  auth?: boolean;
}

interface Relay {
  server: http.Server;
  port: number;
  signature: string;
  credential: RelayCredential | null;
}

const RELAY_AUTH_REALM = 'chrome-mcp-relay';

function createRelayCredential(): RelayCredential {
  const username = `relay-${randomBytes(8).toString('hex')}`;
  const password = randomBytes(24).toString('hex');
  const token = Buffer.from(`${username}:${password}`).toString('base64');
  return { username, password, authorization: `Basic ${token}` };
}

/** Constant-time verification of the Proxy-Authorization header. */
function isRelayAuthorized(
  header: string | string[] | undefined,
  credential: RelayCredential | null,
): boolean {
  if (!credential) return true;
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== 'string') return false;
  const match = /^Basic\s+(\S+)\s*$/i.exec(raw);
  if (!match) return false;
  const actual = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(credential.authorization.slice('Basic '.length), 'utf8');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sendHttpAuthChallenge(res: http.ServerResponse): void {
  res.writeHead(407, {
    'Proxy-Authenticate': `Basic realm="${RELAY_AUTH_REALM}"`,
    'Content-Type': 'text/plain',
    Connection: 'close',
  });
  res.end(
    'Proxy authentication required: this loopback relay requires its per-relay Proxy-Authorization credential.',
  );
}

function connectAuthChallenge(): string {
  const body =
    'Proxy authentication required: this loopback relay requires its per-relay Proxy-Authorization credential.';
  return (
    'HTTP/1.1 407 Proxy Authentication Required\r\n' +
    `Proxy-Authenticate: Basic realm="${RELAY_AUTH_REALM}"\r\n` +
    'Connection: close\r\n' +
    `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`
  );
}

let hopTimeoutMs = 10_000;

/** Tests use a short timeout so a hung hop is exercised quickly. */
export function setChainHopTimeoutForTests(ms: number): void {
  hopTimeoutMs = ms;
}

/** A hop that accepts TCP but never answers must not hang the request forever. */
function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${hopTimeoutMs}ms`)),
      hopTimeoutMs,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function hopLabel(hop: ChainHop): string {
  return `${hop.type}://${hop.host}:${hop.port}`;
}

function hopSignature(hops: ChainHop[]): string {
  return createHash('sha1').update(JSON.stringify(hops)).digest('hex');
}

async function readN(socket: net.Socket, length: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let remaining = length;
  while (remaining > 0) {
    const chunk = socket.read(remaining) as Buffer | null;
    if (chunk && chunk.length) {
      chunks.push(chunk);
      remaining -= chunk.length;
      continue;
    }
    await once(socket, 'readable');
  }
  return Buffer.concat(chunks);
}

async function readUntil(socket: net.Socket, marker: string): Promise<Buffer> {
  let buffer = Buffer.alloc(0);
  for (;;) {
    const index = buffer.indexOf(marker);
    if (index >= 0) {
      const end = index + marker.length;
      const rest = buffer.subarray(end);
      if (rest.length) socket.unshift(rest);
      return buffer.subarray(0, end);
    }
    const chunk = socket.read() as Buffer | null;
    if (chunk && chunk.length) {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 64 * 1024) throw new Error('proxy response too large');
      continue;
    }
    await once(socket, 'readable');
  }
}

function basicAuth(hop: ChainHop): string {
  if (!hop.username) return '';
  const token = Buffer.from(`${hop.username}:${hop.password ?? ''}`).toString('base64');
  return `Proxy-Authorization: Basic ${token}\r\n`;
}

function connectTcp(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`connect ${host}:${port} timed out after ${hopTimeoutMs}ms`));
    }, hopTimeoutMs);
    const onError = (error: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    socket.once('error', onError);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.off('error', onError);
      socket.setNoDelay(true);
      resolve(socket);
    });
  });
}

function upgradeTls(socket: net.Socket, host: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host });
    secure.once('error', reject);
    secure.once('secureConnect', () => resolve(secure));
  });
}

async function httpConnect(socket: net.Socket, next: ChainHop, proxy: ChainHop): Promise<void> {
  const authority = `${next.host}:${next.port}`;
  socket.write(
    `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${basicAuth(proxy)}Proxy-Connection: keep-alive\r\n\r\n`,
  );
  const response = await readUntil(socket, '\r\n\r\n');
  const statusLine = response.toString('latin1').split('\r\n')[0] ?? '';
  const match = /^HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine);
  if (!match || Number(match[1]) < 200 || Number(match[1]) >= 300) {
    throw new Error(`proxy ${proxy.host}:${proxy.port} CONNECT failed: ${statusLine}`);
  }
}

async function socks5Connect(socket: net.Socket, next: ChainHop, hop: ChainHop): Promise<void> {
  const withAuth = !!hop.username;
  socket.write(Buffer.from(withAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
  let reply = await readN(socket, 2);
  if (reply[0] !== 0x05) throw new Error('SOCKS5: bad version');
  if (reply[1] === 0x02) {
    const user = Buffer.from(hop.username ?? '');
    const pass = Buffer.from(hop.password ?? '');
    const auth = Buffer.concat([
      Buffer.from([0x01, user.length]),
      user,
      Buffer.from([pass.length]),
      pass,
    ]);
    socket.write(auth);
    reply = await readN(socket, 2);
    if (reply[1] !== 0x00) throw new Error('SOCKS5: authentication failed');
  } else if (reply[1] !== 0x00) {
    throw new Error('SOCKS5: no acceptable authentication method');
  }
  const hostBuffer = Buffer.from(next.host);
  const isIpv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(next.host);
  const address = isIpv4
    ? Buffer.concat([Buffer.from([0x01]), Buffer.from(next.host.split('.').map(Number))])
    : Buffer.concat([Buffer.from([0x03, hostBuffer.length]), hostBuffer]);
  const port = Buffer.alloc(2);
  port.writeUInt16BE(next.port, 0);
  socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), address, port]));
  const head = await readN(socket, 4);
  if (head[0] !== 0x05 || head[1] !== 0x00) throw new Error('SOCKS5: connect rejected');
  const atyp = head[3];
  if (atyp === 0x01) {
    await readN(socket, 4);
  } else if (atyp === 0x04) {
    await readN(socket, 16);
  } else if (atyp === 0x03) {
    const length = (await readN(socket, 1))[0];
    await readN(socket, length);
  } else {
    throw new Error('SOCKS5: unknown address type');
  }
  await readN(socket, 2);
}

async function socks4Connect(
  socket: net.Socket,
  next: ChainHop,
  hop: ChainHop,
  resolve: (host: string) => Promise<string>,
): Promise<void> {
  const ip = await resolve(next.host);
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) throw new Error('SOCKS4 requires an IPv4 target');
  const port = Buffer.alloc(2);
  port.writeUInt16BE(next.port, 0);
  const user = Buffer.from(hop.username ?? '');
  const request = Buffer.concat([
    Buffer.from([0x04, 0x01]),
    port,
    Buffer.from(ip.split('.').map(Number)),
    user,
    Buffer.from([0x00]),
  ]);
  socket.write(request);
  const reply = await readN(socket, 8);
  if (reply[1] !== 0x5a) throw new Error('SOCKS4: connect rejected');
}

async function openChain(
  hops: ChainHop[],
  targetHost: string,
  targetPort: number,
): Promise<net.Socket> {
  let socket = await connectTcp(hops[0].host, hops[0].port);
  if (hops[0].type === 'https') {
    socket = await withTimeout(upgradeTls(socket, hops[0].host), `TLS ${hops[0].host}`);
  }
  for (let index = 0; index < hops.length; index += 1) {
    const hop = hops[index];
    const next =
      index === hops.length - 1
        ? ({ host: targetHost, port: targetPort } as ChainHop)
        : hops[index + 1];
    try {
      if (hop.type === 'socks5') {
        await withTimeout(socks5Connect(socket, next, hop), `SOCKS5 ${hopLabel(hop)}`);
      } else if (hop.type === 'socks4') {
        await withTimeout(
          socks4Connect(socket, next, hop, (host) => resolveIpv4(host)),
          `SOCKS4 ${hopLabel(hop)}`,
        );
      } else {
        await withTimeout(httpConnect(socket, next, hop), `CONNECT ${hopLabel(hop)}`);
      }
    } catch (error) {
      socket.destroy();
      throw error;
    }
    if (index < hops.length - 1 && hops[index + 1].type === 'https') {
      socket = await withTimeout(
        upgradeTls(socket, hops[index + 1].host),
        `TLS ${hops[index + 1].host}`,
      );
    }
  }
  return socket;
}

async function resolveIpv4(host: string): Promise<string> {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return host;
  const dns = await import('node:dns/promises');
  const result = await dns.lookup(host, { family: 4 });
  return result.address;
}

function parseTarget(target: string): { host: string; port: number } | null {
  const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(target);
  if (!match) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: match[1], port };
}

function createRelayServer(hops: ChainHop[], credential: RelayCredential | null): http.Server {
  const server = http.createServer((req, res) => {
    if (!isRelayAuthorized(req.headers['proxy-authorization'], credential)) {
      sendHttpAuthChallenge(res);
      return;
    }
    void (async () => {
      let target: URL;
      try {
        target = new URL(String(req.url || ''));
      } catch {
        res.writeHead(400).end('bad proxy request');
        return;
      }
      const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
      let upstream: net.Socket;
      try {
        upstream = await openChain(hops, target.hostname, port);
      } catch (error: any) {
        res.writeHead(502).end(`proxy chain failed: ${error?.message || error}`);
        return;
      }
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        if (/^proxy-/i.test(name) || /^connection$/i.test(name)) continue;
        headers.push(`${name}: ${req.rawHeaders[i + 1]}`);
      }
      headers.push('Connection: close');
      upstream.write(
        `${req.method} ${target.pathname}${target.search} HTTP/1.1\r\n${headers.join('\r\n')}\r\n\r\n`,
      );
      const hasBody =
        Number(req.headers['content-length'] || 0) > 0 ||
        /chunked/i.test(String(req.headers['transfer-encoding'] || ''));
      if (hasBody) req.pipe(upstream);
      // The upstream bytes are a complete raw HTTP response (status line and
      // all); write them to the socket instead of letting http.Server add its
      // own status/headers.
      const clientSocket = res.socket;
      upstream.on('data', (chunk) => clientSocket?.write(chunk));
      upstream.on('end', () => clientSocket?.end());
      upstream.on('error', () => clientSocket?.destroy());
      req.on('error', () => upstream.destroy());
    })();
  });

  server.on('connect', (req, client, head) => {
    if (!isRelayAuthorized(req.headers['proxy-authorization'], credential)) {
      client.on('error', () => {});
      client.end(connectAuthChallenge());
      return;
    }
    void (async () => {
      const target = parseTarget(String(req.url || ''));
      if (!target) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      let upstream: net.Socket;
      try {
        upstream = await openChain(hops, target.host, target.port);
      } catch (error: any) {
        client.end(`HTTP/1.1 502 Bad Gateway\r\n\r\n${error?.message || error}`);
        return;
      }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
      const teardown = () => {
        client.destroy();
        upstream.destroy();
      };
      client.on('error', teardown);
      upstream.on('error', teardown);
    })();
  });
  return server;
}

/** Manage one loopback HTTP proxy per configured chain. */
export class ProxyChainRelay {
  private relays = new Map<string, Relay>();
  private readonly requireAuth: boolean;

  constructor(options: ProxyChainRelayOptions = {}) {
    const env = process.env.CHROME_MCP_PROXY_RELAY_AUTH?.trim().toLowerCase();
    const explicit = options.requireAuth ?? options.auth;
    const envOptOut = env === '0' || env === 'false' || env === 'off';
    this.requireAuth = explicit !== undefined ? explicit : !envOptOut;
  }

  /** Per-relay credential for a chain, or null when auth is disabled / unknown. */
  getCredential(chainId: string): RelayCredential | null {
    const credential = this.relays.get(chainId)?.credential ?? null;
    return credential ? { ...credential } : null;
  }

  /** Alias for getCredential. */
  credentialFor(chainId: string): RelayCredential | null {
    return this.getCredential(chainId);
  }

  /** Alias for credentials(). */
  getCredentials(): Record<string, RelayCredential> {
    return this.credentials();
  }

  /** Snapshot of all per-relay credentials (for the hub route / tests). */
  credentials(): Record<string, RelayCredential> {
    const out: Record<string, RelayCredential> = {};
    for (const [id, relay] of this.relays) {
      if (relay.credential) out[id] = { ...relay.credential };
    }
    return out;
  }

  async sync(chains: ChainDefinition[]): Promise<Record<string, number>> {
    const result = await this.syncWithCredentials(chains);
    return result.ports;
  }

  async syncWithCredentials(
    chains: ChainDefinition[],
  ): Promise<{ ports: Record<string, number>; credentials: Record<string, RelayCredential> }> {
    const wanted = new Map(chains.filter((chain) => chain.hops.length).map((c) => [c.id, c]));
    for (const [id, relay] of [...this.relays]) {
      const chain = wanted.get(id);
      if (!chain || hopSignature(chain.hops) !== relay.signature) {
        relay.server.close();
        this.relays.delete(id);
      }
    }
    for (const chain of wanted.values()) {
      if (this.relays.has(chain.id)) continue;
      const credential = this.requireAuth ? createRelayCredential() : null;
      const server = createRelayServer(chain.hops, credential);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === 'string') continue;
      this.relays.set(chain.id, {
        server,
        port: address.port,
        signature: hopSignature(chain.hops),
        credential,
      });
    }
    const ports: Record<string, number> = {};
    for (const [id, relay] of this.relays) ports[id] = relay.port;
    return { ports, credentials: this.credentials() };
  }

  close(): void {
    for (const relay of this.relays.values()) relay.server.close();
    this.relays.clear();
  }
}
