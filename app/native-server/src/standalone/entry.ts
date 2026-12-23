#!/usr/bin/env node
/**
 * Standalone bridge entrypoint (single-file build).
 *
 * Modes:
 *   node chromabridge-bridge.mjs                 -> start the local hub
 *   node chromabridge-bridge.mjs --stdio         -> hub (if port free) + MCP over stdio
 *
 * The hub serves:
 *   - MCP:        http://127.0.0.1:<port>/mcp  (Streamable HTTP)
 *   - SSE MCP:    http://127.0.0.1:<port>/sse
 *   - Extension:  ws://127.0.0.1:<port>/bridge
 */
// Must stay first: exits early on unsupported Node.js versions.
import { MIN_NODE_VERSION_LABEL } from './check-node-version';
import { NATIVE_SERVER_PORT } from '../constant';
import serverInstance from '../server';
import bridgeHostInstance from '../bridge-host';
import {
  formatTokenFingerprint,
  formatTokenForDisplay,
  generateNonce,
  isValidToken,
  normalizeToken,
  verifyHubProof,
} from '../bridge-auth';
import { startStdioProxy } from './stdio-proxy';
import { createDoctorReport, formatDoctorReport, probeExtensionOnline } from './doctor';
import { decideHubReuse } from './hub-reuse';
import fileHandler from '../file-handler';
import { parseArgs, type CliOptions } from './cli-options';
import { configureTools, getToolsRuntimeInfo, collectToolsForList } from '../mcp/register-tools';

const HUB_BIND_RETRIES = 6;

/** stderr disappears with the MCP client; writing to it again can recurse. */
function safeStderr(text: string): void {
  if (process.stderr.destroyed) return;
  try {
    process.stderr.write(text);
  } catch {
    // ignore
  }
}

interface PairingToken {
  token: string;
  display: string;
  source: 'cli' | 'env';
}

function printHelp(): void {
  process.stderr.write(`ChromaBridge (standalone)

Usage:
  CHROME_MCP_BRIDGE_TOKEN=<token> node chromabridge-bridge.mjs [options]
  node chromabridge-bridge.mjs doctor     Inspect local Chrome/Chromium/Edge + versions

Pairing token (required):
  CHROME_MCP_BRIDGE_TOKEN=<token>   Recommended: set the environment variable so
                                     the token is not visible in process args.
      --token <token>               Alternative: pass it as a flag (at least 32
                                     hex characters).
      --show-token                  Hub mode: print the full token at startup.
                                     By default only a non-reversible fingerprint
                                     is printed, so logs do not leak the secret.

Options:
  -p, --port <port>              HTTP/WebSocket port (default ${NATIVE_SERVER_PORT})
      --stdio                    Speak MCP over stdio (for Claude Code / Cursor)
      --reuse-hub                With --stdio: reuse an already-running hub that proves the
                                 same pairing token. Policy/origin/background flags are
                                 rejected unless this flag is passed explicitly.
      --allow-origin <origin>    Accept an additional chrome-extension:// origin
      --any-origin               Accept any chrome-extension:// origin (development only)
      --no-background            Disable the silent background browser
      --browser-path <path>      Chrome/Chromium executable for the background browser
      --extension-path <dir>     Unpacked extension directory (contains manifest.json)
      --background-profile <dir> Explicit retained profile dir for one managed instance (legacy)
      --background-regular-profile <dir>  Explicit retained dir for one regular managed instance (legacy)
      --background-mode <mode>   private (default: headless, temporary profile) or
                                 regular (persistent profile, visible window)
      --background-headed        Show the private instance's window (debug)
      --background-idle-minutes <n>  Stop after n idle minutes (0 = never; default 10 for private, never for regular)
      --stealth                  Opt-in anti-detection launch hardening for background instances
      --stealth-timezone <tz>    IANA timezone for stealth mode (default: system TZ)
      --stealth-locale <tag>     Locale for stealth mode (default: system)
      --stealth-user-agent <ua>  Explicit User-Agent for stealth mode
      --tool-profile <profile>   minimal | core | full (default full) - limits tools/list size
      --allow-url <rule>         Allow only URLs matching a rule (repeatable); e.g.
                                 https://example.com, *.example.com, https://example.com/docs/*
      --block-url <rule>         Block URLs matching a rule (repeatable; wins over --allow-url)
      --read-only                Only expose read-only tools (add --allow-tool to extend)
      --allow-tool <name>        Extra tool name allowed in read-only mode (repeatable)
      --disable-tool <name>      Hide/deny a tool (repeatable; trailing * wildcard allowed)
      --config <path>            Security policy JSON (default ~/.config/chrome-mcp-plus/config.json)
  -v, --version                  Print the Node.js version and exit
      --doctor                   Same as doctor (diagnose browser discovery and
                                 recommend Chrome for Testing / CHROME_MCP_BROWSER_PATH)
  -h, --help                     Show this help

Security policy file (~/.config/chrome-mcp-plus/config.json):
  { "security": { "allowedOrigins": [], "blockedOrigins": [], "readOnly": false,
                  "allowedTools": [], "disabledTools": [] } }
  CLI flags and CHROME_MCP_* environment variables override the file.
  Origin rules only cover tool URL arguments (navigate, get_web_content, network_request,
  file upload URL, window create); redirects and subresources are not filtered. While
  allow/block rules are active, chrome_http_rules and chrome_proxy mutations are denied
  because they can bypass those rules.

File handling:
  Uploads are written to a per-request 0700 directory under <tmp>/chrome-mcp-uploads
  (files 0600). Reading local files through chrome_upload_file filePath, formData
  filePath or the trace analyzer is limited to the uploads directory plus
  CHROME_MCP_UPLOAD_DIRS (path-delimiter separated). Downloads require https and
  private/reserved/metadata addresses are blocked.

Background browser environment variables:
  CHROME_MCP_BACKGROUND=0             Disable it
  CHROME_MCP_BROWSER_PATH=<path>      Chrome/Chromium executable
  CHROME_MCP_EXTENSION_PATH=<dir>     Unpacked extension directory
  CHROME_MCP_BACKGROUND_MODE=<mode>   private (default) or regular
  CHROME_MCP_BACKGROUND_PROFILE=<dir> Profile for private mode
  CHROME_MCP_BACKGROUND_REGULAR_PROFILE=<dir> Profile for regular mode
  CHROME_MCP_BACKGROUND_IDLE_MS=<ms>  Idle timeout (omitted: 10 min private, never regular)
  CHROME_MCP_BACKGROUND_NO_SANDBOX=1  Explicitly run Chrome without its sandbox
                                      (required when the bridge runs as root on Linux)
  CHROME_MCP_STEALTH=1                Opt-in anti-detection launch hardening
  CHROME_MCP_STEALTH_TIMEZONE=<tz>    Stealth IANA timezone (default: system)
  CHROME_MCP_STEALTH_LOCALE=<tag>     Stealth locale (default: system)
  CHROME_MCP_STEALTH_USER_AGENT=<ua>  Explicit stealth User-Agent

  The background browser communicates with the bridge over a DevTools pipe
  (--remote-debugging-pipe). It opens no DevTools TCP/HTTP port.

Security / tool budget environment variables:
  CHROME_MCP_CONFIG=<path>            Policy JSON path
  CHROME_MCP_ALLOWED_ORIGINS=<list>   Comma-separated URL rules
  CHROME_MCP_BLOCKED_ORIGINS=<list>   Comma-separated URL rules
  CHROME_MCP_READ_ONLY=1              Read-only tool set
  CHROME_MCP_ALLOWED_TOOLS=<list>     Extra tools allowed in read-only mode
  CHROME_MCP_DISABLED_TOOLS=<list>    Tools to hide/deny
  CHROME_MCP_TOOL_PROFILE=<profile>   minimal | core | full
  CHROME_MCP_UPLOAD_DIRS=<dirs>       Extra directories allowed for local file reads

Generate a token once, then use the same value here and in the extension popup:
  node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"

The Chrome extension connects out to ws://127.0.0.1:<port>/bridge and must
prove knowledge of the token before any browser command is accepted.
Requires Node.js >= ${MIN_NODE_VERSION_LABEL}, or use a compiled binary build.
`);
}

/** Redirect console.log/info to stderr so stdio MCP output stays clean. */
function redirectLogsToStderr(): void {
  const toStderr = (...args: any[]) => {
    process.stderr.write(
      args.map((arg) => (typeof arg === 'string' ? arg : safeStringify(arg))).join(' ') + '\n',
    );
  };
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

interface HubProbe {
  alive: boolean;
}

async function probeHub(port: number, token: string): Promise<HubProbe> {
  try {
    const nonce = generateNonce();
    const res = await fetch(`http://127.0.0.1:${port}/ping?nonce=${nonce}`, {
      signal: AbortSignal.timeout(700),
    });
    if (!res.ok) return { alive: false };
    const body = (await res.json()) as { message?: string; proof?: string };
    if (body?.message !== 'pong' || typeof body?.proof !== 'string') return { alive: false };
    // Only reuse a hub that proves it knows the same pairing token; any local
    // process can answer /ping.
    if (!verifyHubProof(token, nonce, body.proof)) return { alive: false };
    return { alive: true };
  } catch {
    return { alive: false };
  }
}

async function hubIsAlive(port: number, token: string): Promise<boolean> {
  return (await probeHub(port, token)).alive;
}

function resolvePairingToken(options: CliOptions): PairingToken {
  const envToken = process.env.CHROME_MCP_BRIDGE_TOKEN;
  const raw = options.token || envToken;
  if (!raw) {
    throw new Error(
      'Missing pairing token. Set CHROME_MCP_BRIDGE_TOKEN (recommended) or pass --token <token>. ' +
        "Generate one with: node -e \"console.log(require('crypto').randomBytes(16).toString('hex'))\"",
    );
  }
  if (!isValidToken(raw)) {
    throw new Error(
      `${options.token ? 'Invalid --token' : 'Invalid CHROME_MCP_BRIDGE_TOKEN'}: ` +
        'expected at least 32 hex characters.',
    );
  }
  const token = normalizeToken(raw);
  return {
    token,
    display: formatTokenForDisplay(token),
    source: options.token ? 'cli' : 'env',
  };
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2), process.env);
  } catch (error: any) {
    process.stderr.write(`[bridge] ${error?.message || String(error)}\n`);
    process.stderr.write('[bridge] Run with --help for usage.\n');
    process.exit(2);
    return;
  }

  if (options.version) {
    process.stderr.write(`${process.version}\n`);
    return;
  }
  if (options.help) {
    printHelp();
    return;
  }
  if (options.doctor) {
    const report = createDoctorReport();
    const rawToken = options.token || process.env.CHROME_MCP_BRIDGE_TOKEN;
    if (rawToken && isValidToken(rawToken)) {
      report.extension = await probeExtensionOnline({
        port: options.port,
        token: normalizeToken(rawToken),
      });
    } else {
      report.extension = {
        status: 'skipped',
        detail:
          'Set CHROME_MCP_BRIDGE_TOKEN (or --token) to probe an already-running hub for extension connectivity.',
      };
    }
    process.stdout.write(`${formatDoctorReport(report)}\n`);
    return;
  }

  if (options.stdio) {
    redirectLogsToStderr();
  }

  let pairing: PairingToken;
  try {
    pairing = resolvePairingToken(options);
  } catch (error: any) {
    process.stderr.write(`[bridge] ${error?.message || String(error)}\n`);
    process.exit(1);
    return;
  }

  bridgeHostInstance.configure({
    allowedExtensionIds: options.allowedExtensionIds,
    allowAnyExtensionOrigin: options.allowAnyExtensionOrigin,
    authToken: pairing.token,
  });
  serverInstance.configureCors({
    allowedExtensionIds: options.allowedExtensionIds,
    allowAnyExtensionOrigin: options.allowAnyExtensionOrigin,
  });
  serverInstance.setBridgeHost(bridgeHostInstance);
  bridgeHostInstance.setServer(serverInstance);

  let hubStarted = false;
  try {
    await serverInstance.start(options.port, bridgeHostInstance);
    hubStarted = true;
  } catch (error: any) {
    if (error?.code === 'EADDRINUSE') {
      // Another bridge instance may already own the port. In stdio mode this is
      // fine: proxy to that hub instead of starting a second one.
      let alive = false;
      for (let attempt = 0; attempt < HUB_BIND_RETRIES && !alive; attempt++) {
        const probe = await probeHub(options.port, pairing.token);
        alive = probe.alive;
        if (!alive) await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (alive) {
        const decision = decideHubReuse({
          stdio: options.stdio,
          reuseHub: options.reuseHub,
          policyFlags: options.policyFlags,
        });
        if (!decision.reuse) {
          if (decision.kind === 'non-stdio') {
            safeStderr(
              `[bridge] Port ${options.port} is already served by another bridge. ` +
                'This invocation runs in hub mode, so it will not reuse that hub.\n' +
                '[bridge] Stop the other bridge first, or choose --port <other-port>. ' +
                'Use --stdio to proxy to it.\n',
            );
          } else {
            safeStderr(
              `[bridge] Port ${options.port} is already served by another bridge, but this ` +
                'invocation supplies policy/origin/background flags that the running hub ' +
                `cannot adopt: ${decision.flags.join(', ')}.\n` +
                '[bridge] Stop the running hub so this process can bind with its own policy, ' +
                "or pass --reuse-hub to explicitly accept the running hub's policy.\n",
            );
          }
          process.exit(1);
          return;
        }
        safeStderr(
          `[bridge] Port ${options.port} is already served by another bridge; reusing it.\n` +
            '[bridge] The extension must be paired with that hub; this process uses its --token ' +
            'only for the HTTP MCP Authorization header.\n' +
            (options.reuseHub
              ? '[bridge] --reuse-hub acknowledged: the running hub keeps its own policy.\n'
              : ''),
        );
      } else {
        process.stderr.write(
          `[bridge] Port ${options.port} is held by an unresponsive or foreign process ` +
            '(it did not answer /ping with the current pairing token).\n' +
            `[bridge] Free it: ss -ltnp | grep ':${options.port} ' then kill the PID, ` +
            'or start with --port <other-port>.\n',
        );
        process.exit(1);
        return;
      }
    } else {
      process.stderr.write(`[bridge] Failed to start: ${error?.message || String(error)}\n`);
      process.exit(1);
      return;
    }
  }

  if (hubStarted) {
    startUploadCleanup();
    configureTools({
      security: options.security,
      securityConfigPath: options.securityConfigPath,
      toolProfile: options.toolProfile,
      log: (message) => process.stderr.write(`[bridge] ${message}\n`),
    });
    const toolsInfo = getToolsRuntimeInfo();
    process.stderr.write(
      `[bridge] Tools: profile=${toolsInfo.profile}, ` +
        `security=${toolsInfo.security.enabled ? 'on' : 'off'}` +
        `${toolsInfo.security.readOnly ? ' (read-only)' : ''}` +
        `${toolsInfo.security.source ? ` (config ${toolsInfo.security.source})` : ''}\n`,
    );
    const legacyProfileFlags: string[] = [];
    if (options.backgroundProfile || process.env.CHROME_MCP_BACKGROUND_PROFILE) {
      legacyProfileFlags.push('--background-profile / CHROME_MCP_BACKGROUND_PROFILE');
    }
    if (options.backgroundRegularProfile || process.env.CHROME_MCP_BACKGROUND_REGULAR_PROFILE) {
      legacyProfileFlags.push(
        '--background-regular-profile / CHROME_MCP_BACKGROUND_REGULAR_PROFILE',
      );
    }
    if (legacyProfileFlags.length > 0) {
      process.stderr.write(
        `[bridge] Warning: ${legacyProfileFlags.join(' and ')} ${
          legacyProfileFlags.length > 1 ? 'are' : 'is'
        } honored only for single-instance starts. Count>1 batches ignore them and ` +
          'use per-instance temporary profiles; prefer the chrome_background_browser ' +
          'profile / retainProfile options.\n',
      );
    }
    bridgeHostInstance.configureBackgroundBrowser({
      enabled: options.backgroundEnabled,
      bridgePort: options.port,
      token: pairing.token,
      mode: options.backgroundMode,
      browserPath: options.browserPath || process.env.CHROME_MCP_BROWSER_PATH,
      extensionPath: options.extensionPath || process.env.CHROME_MCP_EXTENSION_PATH,
      profileDir: options.backgroundProfile || process.env.CHROME_MCP_BACKGROUND_PROFILE,
      regularProfileDir:
        options.backgroundRegularProfile || process.env.CHROME_MCP_BACKGROUND_REGULAR_PROFILE,
      // undefined lets the per-mode default decide (private=headless, regular=visible).
      headless: options.backgroundHeaded ? false : undefined,
      idleTimeoutMs: options.backgroundIdleMs,
      stealth: options.stealth,
      timezone: options.stealthTimezone,
      locale: options.stealthLocale,
      userAgent: options.stealthUserAgent,
    });
    const idleLabel =
      options.backgroundIdleMs === undefined
        ? options.backgroundMode === 'regular'
          ? 'never'
          : '600s'
        : `${Math.round(options.backgroundIdleMs / 1000)}s`;
    process.stderr.write(
      `[bridge] Browser instance: ${options.backgroundEnabled ? `enabled (${options.backgroundMode} mode${options.stealth ? ', stealth' : ''}, idle ${idleLabel})` : 'disabled'}\n`,
    );
    process.stderr.write(
      `[bridge] MCP endpoint: http://127.0.0.1:${options.port}/mcp\n` +
        `[bridge] Waiting for the Chrome extension at ws://127.0.0.1:${options.port}/bridge\n`,
    );
    if (options.stdio) {
      // stderr is captured by the MCP client's log files; do not echo the secret there.
      process.stderr.write(
        '[bridge] Pairing token: configured. Enter the same token in the extension popup.\n',
      );
    } else {
      const sourceLabel =
        pairing.source === 'cli' ? 'from --token' : 'from CHROME_MCP_BRIDGE_TOKEN';
      if (options.showToken) {
        process.stderr.write(
          `[bridge] Pairing token: ${formatTokenForDisplay(pairing.token)} (${sourceLabel})\n` +
            '[bridge] Enter the same token in the extension popup.\n',
        );
      } else {
        process.stderr.write(
          `[bridge] Pairing token fingerprint: ${formatTokenFingerprint(pairing.token)} ` +
            `(${sourceLabel})\n` +
            '[bridge] Pass --show-token to print the full token, then enter it in the ' +
            'extension popup.\n',
        );
      }
    }
  }

  if (options.stdio) {
    await startStdioProxy(`http://127.0.0.1:${options.port}/mcp`, pairing.token, {
      // Re-prove hub identity before every connect/reconnect so the bearer
      // token never reaches a process that replaced the original hub.
      verifyHub: () => hubIsAlive(options.port, pairing.token),
      // This process owns the hub, so tools/list can be built in-process from
      // the same policy-configured collector the hub handler uses. That skips
      // the HTTP client connection on the first call. configureTools() ran
      // above (hubStarted branch), so the profile/policy are already applied.
      // A reused external hub keeps the HTTP fallback.
      ...(hubStarted
        ? {
            listTools: async () => ({ tools: await collectToolsForList() }),
          }
        : {}),
    });
    process.stderr.write('[bridge] MCP stdio proxy ready.\n');
    // An MCP client disconnect closes stdin. Keep the hub alive only while a
    // client owns this stdio process; otherwise the port stays occupied by a
    // zombie bridge that the next reconnect cannot reuse.
    const onStdioClosed = () => void shutdown('stdio closed');
    process.stdin.once('end', onStdioClosed);
    process.stdin.once('close', onStdioClosed);
    process.stdin.once('error', onStdioClosed);
    return;
  }

  process.stderr.write('[bridge] Running. Press Ctrl+C to stop.\n');
}

const UPLOAD_CLEANUP_INTERVAL_MS = 30 * 60 * 1000;
let cleanupTimer: NodeJS.Timeout | null = null;

function startUploadCleanup(): void {
  try {
    fileHandler.cleanupOldFiles();
  } catch {
    // ignore
  }
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    try {
      fileHandler.cleanupOldFiles();
    } catch {
      // ignore
    }
  }, UPLOAD_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();
}

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) {
    // Re-entry from a second stream event (end + close) or signal. The first
    // call owns the force timer; returning keeps it armed.
    return;
  }
  shuttingDown = true;
  safeStderr(`[bridge] Received ${signal}, shutting down...\n`);
  // Closing many dead extension sockets / Fastify connections can hang. Never
  // keep the port occupied forever: force exit shortly after a graceful try.
  const forceExit = setTimeout(() => {
    safeStderr('[bridge] Shutdown timed out; forcing exit.\n');
    process.exit(0);
  }, 1500);
  forceExit.unref?.();
  try {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
    await bridgeHostInstance.disposeBackgroundBrowser();
    await bridgeHostInstance.shutdown();
    await serverInstance.stop();
  } catch {
    // ignore
  } finally {
    clearTimeout(forceExit);
  }
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGHUP', () => void shutdown('SIGHUP'));
process.on('exit', () => {
  void bridgeHostInstance.disposeBackgroundBrowser();
});
function fatalLog(label: string, value: unknown): void {
  const code = (value as NodeJS.ErrnoException)?.code;
  safeStderr(`[bridge] ${label}: ${String((value as any)?.stack || value)}\n`);
  // A broken pipe from a command write (e.g. a background browser DevTools
  // pipe that died) is not a reason to kill the bridge. If the MCP stdout
  // stream itself is gone, shut down gracefully; otherwise stay alive.
  if (code === 'EPIPE' || code === 'ECONNRESET') {
    if (process.stdout.destroyed || process.stdout.writableEnded) {
      void shutdown('stdout closed');
    }
    return;
  }
  if (process.stderr.destroyed) {
    // Cannot report a real failure through a closed log stream.
    process.exit(1);
    return;
  }
  // Real uncaught exceptions/rejections are failures: non-zero lets the MCP
  // client surface them and relaunch.
  process.exit(1);
}
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error?.code === 'EPIPE' || error?.code === 'ECONNRESET') void shutdown('stdout closed');
});
process.stderr.on('error', () => {
  // Do not write here: stderr is the broken stream.
});
process.on('uncaughtException', (error) => fatalLog('Uncaught exception', error));
process.on('unhandledRejection', (reason) => fatalLog('Unhandled rejection', reason));

main().catch((error) => fatalLog('Fatal error', error));
