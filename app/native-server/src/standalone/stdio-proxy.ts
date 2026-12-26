/**
 * MCP over stdio -> the local bridge's Streamable HTTP endpoint.
 *
 * This is what an MCP client launches (`node chromabridge-bridge.mjs --stdio`).
 * Unlike the legacy stdio proxy it does not read a config file: the hub URL is
 * passed in by the entrypoint.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { MCP_SERVER_INSTRUCTIONS, PRODUCT_DISPLAY_VERSION } from '../constant';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { assertHubVerified, STDIO_PING_TIMEOUT_MS } from './hub-identity';

export type ToolsListResult = Awaited<ReturnType<Client['listTools']>>;

export interface StdioProxyOptions {
  /**
   * Re-prove the hub knows the pairing token before any MCP connect/reconnect.
   * Without it the proxy could send the bearer token to a process that
   * replaced the original hub on the same port.
   */
  verifyHub?: () => Promise<boolean> | boolean;
  /**
   * In-process tools/list provider. When this process owns the hub there is no
   * need to pay for an HTTP client connection: the proxy can build the exact
   * same payload the hub's own handler would. When set, tools/list never
   * touches `ensureClient()` (callTool still goes over HTTP).
   */
  listTools?: () => Promise<ToolsListResult>;
}

let mcpClient: Client | null = null;
let requestHeaders: Record<string, string> = {};

export const DEFAULT_TOOLS_CACHE_TTL_MS = 10_000;

/**
 * Resolve the tools/list cache TTL. `CHROME_MCP_TOOLS_CACHE_MS` overrides the
 * 10s default; `0` disables result caching (single-flight coalescing stays on).
 */
export function resolveToolsCacheTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.CHROME_MCP_TOOLS_CACHE_MS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_TOOLS_CACHE_TTL_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_TOOLS_CACHE_TTL_MS;
  return parsed;
}

function logDebug(message: string, error?: unknown): void {
  const enabled = process.env.CHROME_MCP_DEBUG === '1' || process.env.CHROME_MCP_DEBUG === 'true';
  if (!enabled) return;
  const detail = error instanceof Error ? error.message : error ? String(error) : '';
  // stderr is safe for a stdio MCP server; stdout carries the JSON-RPC stream.
  process.stderr.write(`[ChromaBridge] ${message}${detail ? `: ${detail}` : ''}\n`);
}

export interface ToolsListCacheStats {
  hits: number;
  misses: number;
  coalesced: number;
  prefetches: number;
  cached: boolean;
  pending: boolean;
  ttlMs: number;
}

export interface ToolsListCacheOptions {
  /** TTL resolver; defaults to `CHROME_MCP_TOOLS_CACHE_MS` / 10s. */
  ttlMs?: () => number;
  /** Clock injection for tests. */
  now?: () => number;
}

/**
 * Short-lived cache for the full tools/list result.
 *
 * One instance per stdio proxy process (a proxy talks to a single hub/profile).
 * A failed refresh never serves the previous result after the TTL expires.
 * A single in-flight `listTools()` request is shared by every concurrent
 * caller and by the startup prefetch.
 */
export class ToolsListCache {
  private cached: ToolsListResult | null = null;
  private cachedAt = 0;
  private pending: Promise<ToolsListResult> | null = null;
  private generation = 0;
  private readonly counts = { hits: 0, misses: 0, coalesced: 0, prefetches: 0 };
  private readonly resolveTtl: () => number;
  private readonly now: () => number;

  constructor(
    private readonly fetchListTools: () => Promise<ToolsListResult>,
    options: ToolsListCacheOptions = {},
  ) {
    this.resolveTtl = options.ttlMs ?? resolveToolsCacheTtlMs;
    this.now = options.now ?? Date.now;
  }

  async get(): Promise<ToolsListResult> {
    const ttlMs = this.resolveTtl();
    if (ttlMs > 0 && this.cached !== null && this.now() - this.cachedAt < ttlMs) {
      this.counts.hits += 1;
      return this.cached;
    }
    if (this.pending) {
      this.counts.coalesced += 1;
      return this.pending;
    }

    this.counts.misses += 1;
    const pending = this.fetchAndStore(ttlMs);
    this.pending = pending;
    void pending.then(
      () => {
        if (this.pending === pending) this.pending = null;
      },
      () => {
        if (this.pending === pending) this.pending = null;
      },
    );
    return pending;
  }

  /** Populate the cache without blocking startup; errors are debug-logged. */
  async prefetch(): Promise<void> {
    this.counts.prefetches += 1;
    try {
      await this.get();
    } catch (error) {
      logDebug('tools/list prefetch failed', error);
    }
  }

  stats(): ToolsListCacheStats {
    return {
      ...this.counts,
      cached: this.cached !== null,
      pending: this.pending !== null,
      ttlMs: this.resolveTtl(),
    };
  }

  /** Test seam: drop cached result, in-flight state and counters. */
  reset(): void {
    this.generation += 1;
    this.cached = null;
    this.cachedAt = 0;
    this.pending = null;
    this.counts.hits = 0;
    this.counts.misses = 0;
    this.counts.coalesced = 0;
    this.counts.prefetches = 0;
  }

  private async fetchAndStore(ttlMs: number): Promise<ToolsListResult> {
    const generation = this.generation;
    const result = await this.fetchListTools();
    if (this.generation === generation) {
      if (ttlMs > 0) {
        this.cached = result;
        this.cachedAt = this.now();
      } else {
        this.cached = null;
        this.cachedAt = 0;
      }
    }
    return result;
  }
}

async function ensureClient(
  url: string,
  verifyHub?: () => Promise<boolean> | boolean,
): Promise<Client> {
  if (mcpClient) {
    // Verify before the liveness ping as well: the existing client carries the
    // Authorization header, so a squatting replacement would receive it.
    if (verifyHub) await assertHubVerified(verifyHub);
    try {
      await mcpClient.ping({ timeout: STDIO_PING_TIMEOUT_MS });
      return mcpClient;
    } catch {
      try {
        await mcpClient.close();
      } catch {
        // ignore
      }
      mcpClient = null;
    }
  }

  // Re-verify immediately before creating the transport that carries the token.
  if (verifyHub) await assertHubVerified(verifyHub);

  const client = new Client(
    { name: 'ChromaBridgeProxy', version: PRODUCT_DISPLAY_VERSION },
    { capabilities: {} },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: requestHeaders },
    }),
  );
  mcpClient = client;
  return client;
}

type ListToolsClient = Pick<Client, 'listTools'>;
type EnsureClient = (
  url: string,
  verifyHub?: () => Promise<boolean> | boolean,
) => Promise<ListToolsClient>;

/**
 * Pick the tools/list source: the in-process provider when the caller owns the
 * hub, otherwise the lazily-connected HTTP client. Exported for tests; the
 * `connect` parameter is a seam so the fallback can be exercised without a hub.
 */
export function createToolsListFetcher(
  url: string,
  options: StdioProxyOptions = {},
  connect: EnsureClient = ensureClient,
): () => Promise<ToolsListResult> {
  if (options.listTools) return options.listTools;
  return async () => {
    const client = await connect(url, options.verifyHub);
    return client.listTools();
  };
}

export async function startStdioProxy(
  url: string,
  token?: string,
  options: StdioProxyOptions = {},
): Promise<void> {
  // Keep the token out of the URL; the hub expects an Authorization header.
  requestHeaders = token ? { Authorization: `Bearer ${token}` } : {};
  const { verifyHub } = options;
  const server = new Server(
    { name: 'ChromaBridge', version: PRODUCT_DISPLAY_VERSION },
    {
      capabilities: { tools: {} },
      instructions: MCP_SERVER_INSTRUCTIONS,
    },
  );

  const toolsCache = new ToolsListCache(createToolsListFetcher(url, options));

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return toolsCache.get();
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const client = await ensureClient(url, verifyHub);
      const result = await client.callTool(
        { name: request.params.name, arguments: request.params.arguments || {} },
        undefined,
        { timeout: 2 * 60 * 1000 },
      );
      return result as any;
    } catch (error: any) {
      return {
        content: [{ type: 'text', text: `Error calling tool: ${error?.message || String(error)}` }],
        isError: true,
      };
    }
  });

  // Warm the cache as early as possible — before/parallel with the stdio
  // transport handshake — so the first real tools/list is already cached.
  // Do not await: startup must not depend on the hub's tools/list (or on an
  // extension round-trip for dynamic flow tools) succeeding. A failure is
  // debug-logged and retried by the first real tools/list call. Skip when
  // caching is explicitly disabled.
  if (resolveToolsCacheTtlMs() > 0) void toolsCache.prefetch();

  await server.connect(new StdioServerTransport());
}
