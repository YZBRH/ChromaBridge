/**
 * HTTP Server - Core server implementation.
 *
 * Responsibilities:
 * - Fastify instance management
 * - Plugin registration (CORS, etc.)
 * - Route delegation to specialized modules
 * - MCP transport handling
 * - Server lifecycle management
 */
import Fastify, { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import {
  NATIVE_SERVER_PORT,
  TIMEOUTS,
  SERVER_CONFIG,
  HTTP_STATUS,
  ERROR_MESSAGES,
} from '../constant';
import { BridgeHost } from '../bridge-host';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { randomUUID } from 'node:crypto';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createMcpServer } from '../mcp/mcp-server';
import { ProxyChainRelay, type ChainDefinition } from '../proxy-chain';
import {
  isAllowedRelayUrl,
  isRedirectStatus,
  readCappedBody,
  RELAY_FETCH_MAX_REDIRECTS,
  resolveRelayRedirect,
} from './relay-fetch';

// ============================================================
// Types
// ============================================================

interface ExtensionRequestPayload {
  data?: unknown;
}

/**
 * Decide whether a browser Origin may use the HTTP surface.
 *
 * String entries in SERVER_CONFIG.CORS_ORIGIN are parsed as URLs and compared
 * by protocol, hostname and port exactly. A substring/prefix check would let
 * `http://127.0.0.1.attacker.example` match `http://127.0.0.1`, and the opaque
 * `Origin: null` value is always rejected.
 */
export function isCorsOriginAllowed(origin: string | undefined | null): boolean {
  // No Origin header (curl, server-to-server, MCP clients) is fine.
  if (origin === undefined || origin === null || origin === '') return true;
  if (origin === 'null') return false;

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  return SERVER_CONFIG.CORS_ORIGIN.some((pattern) => {
    if (pattern instanceof RegExp) return pattern.test(origin);
    let rule: URL;
    try {
      rule = new URL(pattern);
    } catch {
      return false;
    }
    return (
      parsed.protocol === rule.protocol &&
      parsed.hostname === rule.hostname &&
      parsed.port === rule.port
    );
  });
}

// ============================================================
// Server Class
// ============================================================

export class Server {
  private fastify: FastifyInstance;
  public isRunning = false;
  private bridgeHost: BridgeHost | null = null;
  private transportsMap: Map<string, StreamableHTTPServerTransport | SSEServerTransport> =
    new Map();
  private proxyChains: ProxyChainRelay;
  constructor(proxyChains?: ProxyChainRelay) {
    this.proxyChains = proxyChains ?? new ProxyChainRelay();
    this.fastify = Fastify({ logger: SERVER_CONFIG.LOGGER_ENABLED });
    void this.setupPlugins();
    this.setupRoutes();
  }

  /**
   * Associate the BridgeHost instance (extension WebSocket transport).
   */
  public setBridgeHost(bridgeHost: BridgeHost): void {
    this.bridgeHost = bridgeHost;
  }

  private async setupPlugins(): Promise<void> {
    await this.fastify.register(cors, {
      origin: (origin, cb) => {
        cb(null, isCorsOriginAllowed(origin));
      },
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      credentials: true,
    });
  }

  private setupRoutes(): void {
    // Health check
    this.setupHealthRoutes();

    // Extension communication
    this.setupExtensionRoutes();

    // MCP routes
    this.setupMcpRoutes();
  }

  // ============================================================
  // Health Routes
  // ============================================================

  private setupHealthRoutes(): void {
    this.fastify.get('/ping', async (request: FastifyRequest, reply: FastifyReply) => {
      const nonce =
        typeof (request.query as any)?.nonce === 'string'
          ? String((request.query as any).nonce)
          : '';
      const proof =
        nonce && /^[0-9a-f]{16,}$/i.test(nonce) ? this.bridgeHost?.createHubProof(nonce) : null;
      reply.status(HTTP_STATUS.OK).send({
        status: 'ok',
        message: 'pong',
        ...(proof ? { nonce, proof } : {}),
      });
    });
  }

  // ============================================================
  // Extension Routes
  // ============================================================

  private setupExtensionRoutes(): void {
    // Local chained-proxy relays requested by the extension. Auth uses the same
    // pairing token; the extension posts the chain hop list and receives the
    // loopback ports Chrome can route through plus per-relay credentials (empty
    // when CHROME_MCP_PROXY_RELAY_AUTH=0 opts out). Credentials are never logged.
    this.fastify.post(
      '/internal/proxy-chains',
      async (request: FastifyRequest, reply: FastifyReply) => {
        if (this.rejectIfUnauthorized(request, reply)) return;
        const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
          chains?: ChainDefinition[];
        };
        const chains = (Array.isArray(body.chains) ? body.chains : [])
          .filter((chain) => chain && typeof chain.id === 'string' && Array.isArray(chain.hops))
          .slice(0, 60)
          .map((chain) => ({ id: chain.id, hops: chain.hops.slice(0, 10) }));
        try {
          const { ports, credentials } = await this.proxyChains.syncWithCredentials(chains);
          reply.send({ success: true, ports, credentials });
        } catch (error: any) {
          reply.code(HTTP_STATUS.INTERNAL_SERVER_ERROR).send({
            success: false,
            error: String(error?.message || error),
          });
        }
      },
    );

    // Direct egress for FOFA lookups: the browser-wide proxy rules would
    // otherwise route the pool fetch through the very proxy that may be dead.
    this.fastify.post(
      '/internal/relay-fetch',
      async (request: FastifyRequest, reply: FastifyReply) => {
        if (this.rejectIfUnauthorized(request, reply)) return;
        const body = (request.body && typeof request.body === 'object' ? request.body : {}) as {
          url?: string;
        };
        let target: URL;
        try {
          target = new URL(String(body.url || ''));
        } catch {
          return reply.code(HTTP_STATUS.BAD_REQUEST).send({ success: false, error: 'invalid url' });
        }
        if (!isAllowedRelayUrl(target)) {
          return reply
            .code(HTTP_STATUS.BAD_REQUEST)
            .send({ success: false, error: 'host not allowed' });
        }
        try {
          // Follow redirects manually so every hop is re-validated; the default
          // follow mode would let a redirect escape the fofa.info allowlist.
          let current = target;
          let response: Response | null = null;
          for (let hop = 0; hop <= RELAY_FETCH_MAX_REDIRECTS; hop++) {
            response = await fetch(current, {
              signal: AbortSignal.timeout(15000),
              headers: { accept: 'application/json' },
              redirect: 'manual',
            });
            if (!isRedirectStatus(response.status)) break;
            const location = response.headers.get('location');
            if (!location) break;
            const next = resolveRelayRedirect(current, location);
            if (!next || !isAllowedRelayUrl(next)) {
              try {
                await response.body?.cancel();
              } catch {
                // ignore
              }
              return reply
                .code(HTTP_STATUS.BAD_REQUEST)
                .send({ success: false, error: 'redirect host not allowed' });
            }
            try {
              await response.body?.cancel();
            } catch {
              // ignore
            }
            if (hop === RELAY_FETCH_MAX_REDIRECTS) {
              return reply
                .code(502) // Bad Gateway: redirect chain did not terminate
                .send({ success: false, error: 'too many redirects' });
            }
            current = next;
          }
          if (!response) {
            return reply
              .code(HTTP_STATUS.INTERNAL_SERVER_ERROR)
              .send({ success: false, error: 'relay fetch failed' });
          }
          const text = await readCappedBody(response);
          reply.send({ success: true, status: response.status, body: text });
        } catch (error: any) {
          reply.code(HTTP_STATUS.INTERNAL_SERVER_ERROR).send({
            success: false,
            error: String(error?.message || error),
          });
        }
      },
    );

    this.fastify.get(
      '/ask-extension',
      async (request: FastifyRequest<{ Body: ExtensionRequestPayload }>, reply: FastifyReply) => {
        if (this.rejectIfUnauthorized(request, reply)) return;
        if (!this.bridgeHost) {
          return reply
            .status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
            .send({ error: ERROR_MESSAGES.NATIVE_HOST_NOT_AVAILABLE });
        }
        if (!this.isRunning) {
          return reply
            .status(HTTP_STATUS.INTERNAL_SERVER_ERROR)
            .send({ error: ERROR_MESSAGES.SERVER_NOT_RUNNING });
        }

        try {
          const extensionResponse = await this.bridgeHost.sendRequestToExtensionAndWait(
            request.query,
            'process_data',
            TIMEOUTS.EXTENSION_REQUEST_TIMEOUT,
            // This is a diagnostic probe, not a tool call: never spawn the
            // silent background browser just to answer it.
            { allowBackgroundLaunch: false },
          );
          return reply.status(HTTP_STATUS.OK).send({ status: 'success', data: extensionResponse });
        } catch (error: unknown) {
          const err = error as Error;
          if (err.message.includes('timed out')) {
            return reply
              .status(HTTP_STATUS.GATEWAY_TIMEOUT)
              .send({ status: 'error', message: ERROR_MESSAGES.REQUEST_TIMEOUT });
          } else {
            return reply.status(HTTP_STATUS.INTERNAL_SERVER_ERROR).send({
              status: 'error',
              message: `Failed to get response from extension: ${err.message}`,
            });
          }
        }
      },
    );
  }

  // ============================================================
  // MCP Routes
  // ============================================================

  /**
   * The HTTP MCP surface is protected by the same pairing token as the
   * extension WebSocket. Clients pass it only in the Authorization header so
   * the secret never appears in URLs or access logs.
   */
  private isHttpAuthorized(request: FastifyRequest): boolean {
    if (!this.bridgeHost || !this.bridgeHost.isAuthEnabled()) return true;
    const header = request.headers['authorization'];
    const bearer =
      typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : undefined;
    return this.bridgeHost.verifyToken(bearer);
  }

  private rejectIfUnauthorized(request: FastifyRequest, reply: FastifyReply): boolean {
    if (this.isHttpAuthorized(request)) return false;
    reply.code(HTTP_STATUS.UNAUTHORIZED).send({ error: ERROR_MESSAGES.INVALID_PAIRING_TOKEN });
    return true;
  }

  private setupMcpRoutes(): void {
    // SSE endpoint
    this.fastify.get('/sse', async (request, reply) => {
      if (this.rejectIfUnauthorized(request, reply)) return;
      try {
        reply.raw.writeHead(HTTP_STATUS.OK, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });

        const transport = new SSEServerTransport('/messages', reply.raw);
        this.transportsMap.set(transport.sessionId, transport);

        reply.raw.on('close', () => {
          this.transportsMap.delete(transport.sessionId);
        });

        const server = createMcpServer();
        await server.connect(transport);

        reply.raw.write(':\n\n');
      } catch (error) {
        if (reply.raw.headersSent) {
          try {
            reply.raw.end();
          } catch {
            // ignore
          }
        } else if (!reply.sent) {
          reply.code(HTTP_STATUS.INTERNAL_SERVER_ERROR).send(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
        }
      }
    });

    // SSE messages endpoint
    this.fastify.post('/messages', async (req, reply) => {
      if (this.rejectIfUnauthorized(req, reply)) return;
      try {
        const { sessionId } = req.query as { sessionId?: string };
        const transport = this.transportsMap.get(sessionId || '') as SSEServerTransport;
        if (!sessionId || !transport) {
          reply.code(HTTP_STATUS.BAD_REQUEST).send('No transport found for sessionId');
          return;
        }

        await transport.handlePostMessage(req.raw, reply.raw, req.body);
      } catch (error) {
        if (reply.raw.headersSent) {
          try {
            reply.raw.end();
          } catch {
            // ignore
          }
        } else if (!reply.sent) {
          reply.code(HTTP_STATUS.INTERNAL_SERVER_ERROR).send(ERROR_MESSAGES.INTERNAL_SERVER_ERROR);
        }
      }
    });

    // MCP POST endpoint
    this.fastify.post('/mcp', async (request, reply) => {
      if (this.rejectIfUnauthorized(request, reply)) return;
      const sessionId = request.headers['mcp-session-id'] as string | undefined;
      let transport: StreamableHTTPServerTransport | undefined = this.transportsMap.get(
        sessionId || '',
      ) as StreamableHTTPServerTransport;

      if (transport) {
        // Transport found, proceed
      } else if (!sessionId && isInitializeRequest(request.body)) {
        const newSessionId = randomUUID();
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => newSessionId,
          onsessioninitialized: (initializedSessionId) => {
            if (transport && initializedSessionId === newSessionId) {
              this.transportsMap.set(initializedSessionId, transport);
            }
          },
        });

        transport.onclose = () => {
          if (transport?.sessionId && this.transportsMap.get(transport.sessionId)) {
            this.transportsMap.delete(transport.sessionId);
          }
        };
        await createMcpServer().connect(transport);
      } else {
        reply.code(HTTP_STATUS.BAD_REQUEST).send({ error: ERROR_MESSAGES.INVALID_MCP_REQUEST });
        return;
      }

      try {
        await transport.handleRequest(request.raw, reply.raw, request.body);
        // The transport writes the HTTP response itself; without hijack()
        // Fastify later calls writeHead() again, producing ERR_HTTP_HEADERS_SENT.
        reply.hijack();
      } catch (error) {
        if (reply.raw.headersSent) {
          try {
            reply.raw.end();
          } catch {
            // ignore
          }
          reply.hijack();
        } else if (!reply.sent) {
          reply
            .code(HTTP_STATUS.INTERNAL_SERVER_ERROR)
            .send({ error: ERROR_MESSAGES.MCP_REQUEST_PROCESSING_ERROR });
        }
      }
    });

    // MCP GET endpoint (SSE stream)
    this.fastify.get('/mcp', async (request, reply) => {
      if (this.rejectIfUnauthorized(request, reply)) return;
      const sessionId = request.headers['mcp-session-id'] as string | undefined;
      const transport = sessionId
        ? (this.transportsMap.get(sessionId) as StreamableHTTPServerTransport)
        : undefined;

      if (!transport) {
        reply.code(HTTP_STATUS.BAD_REQUEST).send({ error: ERROR_MESSAGES.INVALID_SSE_SESSION });
        return;
      }

      // Let the StreamableHTTP transport write the SSE headers itself. Setting
      // and flushing them here makes its Node adapter call writeHead() again,
      // which raises ERR_HTTP_HEADERS_SENT on every GET /mcp.
      try {
        await transport.handleRequest(request.raw, reply.raw);
        reply.hijack();
      } catch (error) {
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
        if (reply.raw.headersSent) {
          reply.hijack();
        }
      }

      request.socket.on('close', () => {
        request.log.info(`SSE client disconnected for session: ${sessionId}`);
      });
    });

    // MCP DELETE endpoint
    this.fastify.delete('/mcp', async (request, reply) => {
      if (this.rejectIfUnauthorized(request, reply)) return;
      const sessionId = request.headers['mcp-session-id'] as string | undefined;
      const transport = sessionId
        ? (this.transportsMap.get(sessionId) as StreamableHTTPServerTransport)
        : undefined;

      if (!transport) {
        reply.code(HTTP_STATUS.BAD_REQUEST).send({ error: ERROR_MESSAGES.INVALID_SESSION_ID });
        return;
      }

      try {
        await transport.handleRequest(request.raw, reply.raw);
        if (reply.raw.headersSent) {
          reply.hijack();
        } else if (!reply.sent) {
          reply.code(HTTP_STATUS.NO_CONTENT).send();
        }
      } catch (error) {
        if (reply.raw.headersSent) {
          try {
            reply.raw.end();
          } catch {
            // ignore
          }
          reply.hijack();
        } else if (!reply.sent) {
          reply
            .code(HTTP_STATUS.INTERNAL_SERVER_ERROR)
            .send({ error: ERROR_MESSAGES.MCP_SESSION_DELETION_ERROR });
        }
      }
    });
  }

  // ============================================================
  // Server Lifecycle
  // ============================================================

  public async start(port = NATIVE_SERVER_PORT, bridgeHost: BridgeHost): Promise<void> {
    this.bridgeHost = bridgeHost;

    if (this.isRunning) {
      return;
    }

    try {
      await this.fastify.listen({ port, host: SERVER_CONFIG.HOST });

      // Set port environment variables after successful listen for ChromaBridge URL resolution
      process.env.CHROME_MCP_PORT = String(port);
      process.env.MCP_HTTP_PORT = String(port);

      // The extension connects out to us over WebSocket at /bridge.
      bridgeHost.attach(this.fastify.server, port);

      this.isRunning = true;
    } catch (err) {
      this.isRunning = false;
      throw err;
    }
  }

  public async stop(): Promise<void> {
    if (!this.isRunning) {
      return;
    }

    try {
      this.proxyChains.close();
      await this.fastify.close();
      this.isRunning = false;
    } catch (err) {
      this.isRunning = false;
      throw err;
    }
  }

  public getInstance(): FastifyInstance {
    return this.fastify;
  }
}

const serverInstance = new Server();
export default serverInstance;
