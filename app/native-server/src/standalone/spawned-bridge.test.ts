/**
 * Spawned-process integration tests for the standalone bridge entrypoint.
 *
 * These exercise real child processes end-to-end: stdio MCP, EADDRINUSE
 * handling, hub reuse policy and signals. No Chrome/extension is involved; the
 * background browser is disabled.
 *
 * The bridge entry is bundled from the current `src/` with esbuild in
 * `beforeAll` (the same shape as `scripts/build-standalone.mjs`, but written to
 * a temp dir), so the tests never spawn a stale `dist-standalone/` artifact and
 * do not pay ts-node startup on every child. esbuild is a devDependency already
 * used by the standalone build.
 *
 * Run them with:
 *   npx jest --coverage=false --runInBand src/standalone/spawned-bridge.test.ts
 *
 * They spawn several short-lived Node processes, so keep `--runInBand` to avoid
 * cross-test port churn. Ports are always allocated dynamically (listen :0) and
 * every child/server is torn down in finally/afterEach.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from '@jest/globals';
import { build, stop as stopEsbuild } from 'esbuild';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..');
const ENTRY = path.join(ROOT, 'src', 'standalone', 'entry.ts');
const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

/** Fresh single-file bundle of the current source, built once per test run. */
let bundleDir: string | undefined;
let bridgeEntry: string;
const PROTOCOL_VERSION = '2024-11-05';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface ExitResult {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface SpawnedBridge {
  child: ChildProcess;
  stdout: string;
  stderr: string;
  /** Parsed newline-delimited stdout lines (JSON-RPC responses). */
  lines: string[];
  /** Resolves once the process exits (never rejects). */
  exit: Promise<ExitResult>;
  exited: boolean;
}

const spawned: SpawnedBridge[] = [];

beforeAll(async () => {
  bundleDir = await mkdtemp(path.join(tmpdir(), 'chrome-mcp-bridge-test-'));
  bridgeEntry = path.join(bundleDir, 'bridge.mjs');
  await build({
    entryPoints: [ENTRY],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: bridgeEntry,
    absWorkingDir: ROOT,
    // The bundle is ESM but some dependencies still reach for `require`.
    banner: {
      js: [
        "import { createRequire as __mcpCreateRequire } from 'node:module';",
        'const require = __mcpCreateRequire(import.meta.url);',
      ].join('\n'),
    },
    legalComments: 'none',
    sourcemap: false,
    minify: false,
    logLevel: 'silent',
  });
}, 60000);

afterAll(async () => {
  // The esbuild JS API keeps a service process alive; without this the Jest
  // worker can be force-exited when another suite shares it.
  await stopEsbuild();
  if (bundleDir) await rm(bundleDir, { recursive: true, force: true });
});

/** Keep CHROME_MCP_* out of the child so policy is exactly what each test passes. */
function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.startsWith('CHROME_MCP_')) continue;
    env[key] = value;
  }
  return {
    ...env,
    CHROME_MCP_BACKGROUND: '0',
    CHROME_MCP_BRIDGE_TOKEN: TOKEN,
    ...extra,
  };
}

function spawnBridge(args: string[], extraEnv: NodeJS.ProcessEnv = {}): SpawnedBridge {
  const child = spawn(process.execPath, [bridgeEntry, ...args], {
    cwd: ROOT,
    env: cleanEnv(extraEnv),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // Never let a lingering grandchild keep the Jest worker alive.
  child.unref();

  const state: SpawnedBridge = {
    child,
    stdout: '',
    stderr: '',
    lines: [],
    exited: false,
    exit: Promise.resolve({ code: null, signal: null }),
  };

  let buffer = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    state.stdout += text;
    buffer += text;
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      state.lines.push(buffer.slice(0, newline).replace(/\r$/, ''));
      buffer = buffer.slice(newline + 1);
    }
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    state.stderr += chunk.toString();
  });
  // EPIPE on stdin/stdout once the pipe is torn down is expected in these tests.
  child.stdin?.on('error', () => {});
  child.stdout?.on('error', () => {});
  child.stderr?.on('error', () => {});

  state.exit = new Promise<ExitResult>((resolve) => {
    child.once('exit', (code, signal) => {
      state.exited = true;
      resolve({ code, signal });
    });
  });
  state.exit.catch(() => {});

  spawned.push(state);
  return state;
}

async function waitForExit(bridge: SpawnedBridge, timeoutMs: number): Promise<ExitResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `bridge did not exit within ${timeoutMs}ms\n--- stderr ---\n${bridge.stderr.slice(-2000)}`,
        ),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([bridge.exit, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Wait for a stderr line matching the predicate (startup signals are on stderr). */
async function waitForStderr(
  bridge: SpawnedBridge,
  predicate: (stderr: string) => boolean,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate(bridge.stderr)) return;
    if (bridge.exited) {
      throw new Error(
        `bridge exited before stderr matched; stderr:\n${bridge.stderr.slice(-2000)}`,
      );
    }
    await delay(25);
  }
  throw new Error(
    `timed out after ${timeoutMs}ms waiting for stderr; stderr:\n${bridge.stderr.slice(-2000)}`,
  );
}

function send(bridge: SpawnedBridge, message: unknown): void {
  if (!bridge.child.stdin || bridge.child.stdin.destroyed) return;
  try {
    bridge.child.stdin.write(`${JSON.stringify(message)}\n`);
  } catch {
    // Child already gone; the caller observes the exit instead.
  }
}

function initializeRequest(id: number) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'spawned-bridge-test', version: '1.0.0' },
    },
  };
}

async function waitForResponse(bridge: SpawnedBridge, id: number, timeoutMs: number): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const line of bridge.lines) {
      try {
        const message = JSON.parse(line);
        if (message?.id === id) return message;
      } catch {
        // Not a JSON-RPC response line (e.g. a stray log); keep scanning.
      }
    }
    if (bridge.exited) {
      throw new Error(
        `bridge exited before responding to id=${id}; stderr:\n${bridge.stderr.slice(-2000)}`,
      );
    }
    await delay(20);
  }
  throw new Error(
    `timed out after ${timeoutMs}ms waiting for id=${id}; stdout:\n${bridge.stdout.slice(-2000)}\n--- stderr ---\n${bridge.stderr.slice(-2000)}`,
  );
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function expectPortFree(port: number, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await canBind(port)) return;
    await delay(50);
  }
  throw new Error(`port ${port} was not released within ${timeoutMs}ms`);
}

async function pingOnce(port: number, nonce: string): Promise<boolean> {
  return new Promise((resolve) => {
    // `agent: false` (and a short timeout) keeps no keep-alive socket behind:
    // the global fetch/undici pool can outlive the suite and make Jest
    // force-exit its worker.
    const request = http.get(
      {
        host: '127.0.0.1',
        port,
        path: `/ping?nonce=${nonce}`,
        agent: false,
        timeout: 500,
      },
      (response) => {
        let data = '';
        response.on('data', (chunk) => (data += chunk));
        response.on('end', () => {
          try {
            const body = JSON.parse(data) as { message?: string };
            resolve(response.statusCode === 200 && body?.message === 'pong');
          } catch {
            resolve(false);
          }
        });
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.on('error', () => resolve(false));
  });
}

async function waitForPing(port: number, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const nonce = 'a'.repeat(16);
  while (Date.now() < deadline) {
    if (await pingOnce(port, nonce)) return;
    await delay(100);
  }
  throw new Error(`hub on port ${port} did not answer /ping within ${timeoutMs}ms`);
}

async function terminate(bridge: SpawnedBridge | undefined): Promise<void> {
  if (!bridge) return;
  const { child } = bridge;
  const closed = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once('close', () => resolve());
  });
  if (!bridge.exited) {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
  // `exit` fires before the stdio pipes are fully closed; waiting for `close`
  // (and destroying the streams) is what lets the Jest worker exit cleanly.
  await Promise.race([Promise.all([bridge.exit, closed]), delay(1000)]);
  child.stdin?.destroy();
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}

afterEach(async () => {
  await Promise.all(spawned.splice(0).map((bridge) => terminate(bridge)));
});

describe('spawned bridge process integration', () => {
  test('stdio mode serves initialize + tools/list, then closes stdin and releases the port', async () => {
    const port = await getFreePort();
    const bridge = spawnBridge(['--stdio', '--port', String(port)]);

    send(bridge, initializeRequest(1));
    const initResponse = await waitForResponse(bridge, 1, 15000);
    expect(initResponse.result?.serverInfo?.name).toBe('ChromaBridge');
    expect(initResponse.result?.capabilities?.tools).toBeDefined();

    send(bridge, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const toolsResponse = await waitForResponse(bridge, 2, 20000);
    expect(Array.isArray(toolsResponse.result?.tools)).toBe(true);
    expect(toolsResponse.result.tools.length).toBeGreaterThan(0);

    // Closing stdin is an MCP client disconnect: the stdio proxy must exit 0
    // quickly so the hub port is not left occupied by a zombie process.
    bridge.child.stdin?.end();
    const result = await waitForExit(bridge, 3000);
    expect(result.code).toBe(0);

    await expectPortFree(port);
  }, 40000);

  test('closed stdout / EPIPE exits cleanly without an error loop or hang', async () => {
    const port = await getFreePort();
    const bridge = spawnBridge(['--stdio', '--port', String(port)]);

    // Ensure the stdio proxy (and its stdout writer) is attached first.
    await waitForStderr(bridge, (stderr) => stderr.includes('MCP stdio proxy ready.'), 15000);

    // Close the read end of the child's stdout. The next response write hits
    // EPIPE; the entrypoint must shut down instead of recursing on stderr or
    // hanging on the still-open hub connection.
    bridge.child.stdout?.destroy();

    const deadline = Date.now() + 5000;
    while (!bridge.exited && Date.now() < deadline) {
      // Re-send until at least one write lands on the broken pipe.
      send(bridge, initializeRequest(1));
      await delay(300);
    }

    const result = await waitForExit(bridge, 5000);
    expect(result.code).toBe(0);
    expect(bridge.stderr).not.toMatch(/Uncaught exception|Unhandled rejection|Maximum call stack/i);
  }, 40000);

  test('unresponsive process on the port fails fast (exit 1) without sending the token', async () => {
    const port = await getFreePort();
    const sockets = new Set<net.Socket>();
    let received = '';
    const dummy = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('data', (chunk) => {
        received += chunk.toString('latin1');
      });
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
      // Deliberately never respond: this simulates a listening but foreign or
      // hung process squatting on the bridge port.
    });

    await new Promise<void>((resolve) => dummy.listen(port, '127.0.0.1', resolve));
    const bridge = spawnBridge(['--stdio', '--port', String(port)]);

    try {
      const startedAt = Date.now();
      const result = await waitForExit(bridge, 8000);
      const elapsed = Date.now() - startedAt;

      expect(result.code).toBe(1);
      expect(elapsed).toBeLessThan(8000);
      expect(bridge.stderr).toContain(String(port));
      expect(bridge.stderr).toMatch(/unresponsive|held by/i);
      // Only the unauthenticated /ping probe is allowed; the bearer token must
      // not be sent to a hub that cannot prove the pairing token.
      expect(received).not.toContain(TOKEN);
      expect(received.toLowerCase()).not.toContain('authorization');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => dummy.close(() => resolve()));
    }
  }, 30000);

  test('healthy hub: policy flags need --reuse-hub, --reuse-hub proxies, non-stdio refuses', async () => {
    const port = await getFreePort();
    const hub = spawnBridge(['--port', String(port)]);

    try {
      await waitForPing(port);

      // 1) --stdio with a policy flag but no --reuse-hub: refuse, because the
      //    running hub cannot adopt this process's --read-only policy.
      const policyRun = spawnBridge(['--stdio', '--port', String(port), '--read-only']);
      const policyResult = await waitForExit(policyRun, 15000);
      expect(policyResult.code).toBe(1);
      expect(policyRun.stderr).toContain('--read-only');
      expect(policyRun.stderr).toContain('--reuse-hub');

      // 2) Same invocation with explicit --reuse-hub: proxy to the hub and
      //    serve MCP normally (read-only tool set comes from the hub).
      const reuseRun = spawnBridge([
        '--stdio',
        '--port',
        String(port),
        '--read-only',
        '--reuse-hub',
      ]);
      send(reuseRun, initializeRequest(1));
      const initResponse = await waitForResponse(reuseRun, 1, 20000);
      expect(initResponse.result?.serverInfo?.name).toBe('ChromaBridge');

      send(reuseRun, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
      const toolsResponse = await waitForResponse(reuseRun, 2, 25000);
      expect(Array.isArray(toolsResponse.result?.tools)).toBe(true);
      expect(toolsResponse.result.tools.length).toBeGreaterThan(0);

      reuseRun.child.stdin?.end();
      const reuseResult = await waitForExit(reuseRun, 5000);
      expect(reuseResult.code).toBe(0);

      // 3) Hub mode (no --stdio) must never claim success while another hub
      //    owns the port: exit 1 and never print "Running.".
      const hubModeRun = spawnBridge(['--port', String(port)]);
      const hubModeResult = await waitForExit(hubModeRun, 15000);
      expect(hubModeResult.code).toBe(1);
      expect(`${hubModeRun.stdout}\n${hubModeRun.stderr}`).not.toMatch(/\[bridge\] Running\./);
    } finally {
      await terminate(hub);
    }
  }, 60000);

  const sighupTest = process.platform === 'win32' ? test.skip : test;
  sighupTest(
    'SIGHUP triggers shutdown and releases the port (Linux/macOS)',
    async () => {
      const port = await getFreePort();
      const hub = spawnBridge(['--port', String(port)]);

      try {
        await waitForPing(port);
        expect(hub.child.kill('SIGHUP')).toBe(true);
        const result = await waitForExit(hub, 3000);
        expect(result.code).toBe(0);
        expect(hub.stderr).toContain('Received SIGHUP');
        await expectPortFree(port);
      } finally {
        await terminate(hub);
      }
    },
    30000,
  );
});
