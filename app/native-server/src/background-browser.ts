/**
 * Silent background browser.
 *
 * The bridge launches a dedicated Chromium/Chrome instance with the ChromaBridge
 * extension loaded, headless by default, and pairs it with the same
 * pairing token. Tool calls without an explicit `instanceId` are routed to this
 * instance, so the user's own browser is not disturbed.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve as resolvePath, sep } from 'node:path';
import { RELEASE_EXTENSION_ID } from './constant';

/** Root for temporary, per-instance profiles owned by the bridge. */
export function managedInstancesRoot(): string {
  return join(tmpdir(), 'chrome-mcp-plus', 'instances');
}

const LOG_PREFIX = '[BackgroundBrowser]';
const DEVTOOLS_TIMEOUT_MS = 20_000;
const CONNECT_TIMEOUT_MS = 15_000;
const IDLE_CHECK_INTERVAL_MS = 30_000;
const DEFAULT_PRIVATE_IDLE_MS = 10 * 60_000;
/**
 * Upper bound for a single CDP control call (bootstrap, teardown, target
 * cleanup). Without a bound a wedged browser leaves the promise pending
 * forever and start()/stop() can never settle.
 */
const PIPE_CONTROL_TIMEOUT_MS = 1_500;
/** Hard ceiling for the whole retained-profile flag clear during stop(). */
const RETAINED_FLAG_CLEAR_TIMEOUT_MS = 1_000;
/** Internal restart reasons that must not look like instance destruction. */
const TRANSIENT_STOP_REASONS = new Set(['mode_change', 'unresponsive', 'start_failed']);

/**
 * private (default): headless, temporary profile — no logins, nothing kept.
 * regular: persistent profile under the config dir, visible window by default,
 *          so the user can sign in and reuse those sessions across restarts.
 */
export type BackgroundBrowserMode = 'private' | 'regular';

export interface BackgroundBrowserStartOptions {
  mode?: BackgroundBrowserMode;
  /** Override window visibility for this start. */
  headless?: boolean;
  /** Anti-detection launch hardening (opt-in; default off). */
  stealth?: boolean;
  /** IANA timezone for stealth mode (e.g. America/New_York). */
  timezone?: string;
  /** Locale for stealth mode (e.g. en-US). */
  locale?: string;
  /** Explicit User-Agent override for stealth mode. */
  userAgent?: string;
  /**
   * Named persistent profile (letters/digits/._-, max 32). Selects
   * ~/.config/chrome-mcp-plus/profiles/<name> and implies regular mode.
   */
  profile?: string;
  /**
   * Keep this instance's profile after it is destroyed. Ignored when a named
   * profile is supplied (named profiles are always retained).
   */
  retainProfile?: boolean;
}

export interface BackgroundBrowserOptions {
  enabled: boolean;
  bridgePort: number;
  token: string;
  browserPath?: string;
  extensionPath?: string;
  /** Profile for the private (temporary) instance. */
  profileDir?: string;
  /** Profile for the regular (persistent) instance. */
  regularProfileDir?: string;
  /** Default mode when a start does not specify one. */
  mode?: BackgroundBrowserMode;
  headless?: boolean;
  /** Default anti-detection hardening for starts that do not override it. */
  stealth?: boolean;
  /** Default IANA timezone for stealth mode. */
  timezone?: string;
  /** Default locale for stealth mode. */
  locale?: string;
  /** Explicit User-Agent override for stealth mode. */
  userAgent?: string;
  /**
   * Explicit retained profile for a single-instance private start. Honored from
   * the legacy `--background-profile` / CHROME_MCP_BACKGROUND_PROFILE flags;
   * ignored for batches with more than one instance. Never deleted.
   */
  legacyProfileDir?: string;
  /**
   * Explicit retained profile for a single-instance regular start. Honored from
   * the legacy `--background-regular-profile` /
   * CHROME_MCP_BACKGROUND_REGULAR_PROFILE flags; ignored for batches.
   */
  legacyRegularProfileDir?: string;
  /** Explicit idle timeout; omitted = 10 min for private, never for regular. */
  idleTimeoutMs?: number;
  /** True once the bridge has a connected instance marked `background`. */
  hasBackgroundInstance: (instanceId?: string) => boolean;
  /** Stable identity for this instance; generated when omitted. */
  instanceId?: string;
  /** Keep the profile directory after this instance is destroyed. */
  retainProfile?: boolean;
  /** Human-readable alias written to the extension's instance metadata. */
  alias?: string;
  /** Notified once when the instance is torn down (stop/crash/shutdown). */
  onExit?: (instanceId: string, reason: string) => void;
  log?: (message: string) => void;
}

export interface BackgroundBrowserStatus {
  enabled: boolean;
  running: boolean;
  starting: boolean;
  /** True while stop() is waiting for the process to exit (or bounded finalization). */
  stopping?: boolean;
  mode: BackgroundBrowserMode;
  /** Named profile in use, or null for the default per-mode profile. */
  profileName: string | null;
  pid: number | null;
  /** Always null: DevTools is exposed over a pipe, never a TCP port. */
  devtoolsPort: number | null;
  browserPath: string | null;
  extensionPath: string | null;
  profileDir: string | null;
  headless: boolean;
  /** True when the instance was launched with anti-detection hardening. */
  stealth?: boolean;
  /** Stealth timezone (null when unset or stealth is off). */
  timezone?: string | null;
  /** Stealth locale (null when unset or stealth is off). */
  locale?: string | null;
  startedAt: number | null;
  lastUsedAt: number | null;
  lastError: string | null;
  /**
   * Per-instance identity. Optional on the interface so legacy controller
   * mocks keep type-checking; `BackgroundBrowser.status()` always sets it.
   */
  instanceId?: string;
  alias?: string;
  /** True when the profile survives destruction (retained / named / legacy). */
  profileRetained?: boolean;
  /** True once a temporary managed profile was deleted after exit. */
  profileRemoved?: boolean;
}

/** Status of a bridge-managed instance: identity fields are always present. */
export interface ManagedBackgroundBrowserStatus extends BackgroundBrowserStatus {
  instanceId: string;
  alias: string;
  profileRetained: boolean;
  profileRemoved?: boolean;
}

/** Minimal controller surface used by BridgeHost (also injectable in tests). */
export interface BackgroundBrowserController {
  readonly enabled: boolean;
  ensureStarted(force?: boolean, options?: BackgroundBrowserStartOptions): Promise<boolean>;
  markUsed(): void;
  status(): BackgroundBrowserStatus;
  stop(reason?: string): Promise<void>;
  dispose(): void;
  /**
   * Optional two-phase disposal so a manager can kill every process first and
   * only then wait for them with one shared deadline. `beginDispose` must be
   * synchronous and return the killed pid (when known); `finishDispose` does
   * bounded per-process waiting and profile cleanup.
   */
  beginDispose?(): { pid?: number } | void;
  finishDispose?(): void | Promise<void>;
}

export function normalizeBackgroundMode(value: unknown): BackgroundBrowserMode {
  return value === 'regular' ? 'regular' : 'private';
}

/**
 * Build the environment for the spawned browser.
 *
 * The browser process never needs bridge configuration, and the pairing token
 * must not leak into a process tree the user can inspect (or that a page could
 * read via /proc/<pid>/environ on some systems). Strip every CHROME_MCP_*
 * variable, including CHROME_MCP_BRIDGE_TOKEN.
 */
export function buildBackgroundBrowserEnv(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith('CHROME_MCP_')) continue;
    env[key] = value;
  }
  return env;
}

/** Build the spawned browser env, applying stealth timezone while stripping CHROME_MCP_*. */
export function buildBackgroundBrowserSpawnEnv(
  source: NodeJS.ProcessEnv = process.env,
  stealthOptions: { stealth?: boolean; timezone?: string | null } = {},
): NodeJS.ProcessEnv {
  const env = buildBackgroundBrowserEnv(source);
  if (stealthOptions.stealth === true && stealthOptions.timezone) {
    env.TZ = stealthOptions.timezone;
  }
  return env;
}

/**
 * Validate an IANA timezone name.
 *
 * Reject flag-looking values (leading `-`/`+`, slashes at the edges) before
 * asking Intl, so `--stealth-timezone --no-stealth` cannot swallow the next
 * flag, then let Intl.DateTimeFormat reject names Chrome would silently treat
 * as UTC.
 */
export function isValidIanaTimezone(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const tz = value.trim();
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(tz)) return false;
  if (/\/\//.test(tz) || tz.endsWith('/')) return false;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const resolved = new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions()
        .timeZone;
      if (typeof resolved !== 'string' || !resolved) return false;
    }
  } catch {
    return false;
  }
  return true;
}

/** Validate a BCP 47 language tag accepted by Chrome's --lang flag. */
export function isValidStealthLocale(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const tag = value.trim();
  if (!/^[A-Za-z][A-Za-z0-9-]{1,34}$/.test(tag)) return false;
  if (/--/.test(tag) || tag.endsWith('-')) return false;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.getCanonicalLocales === 'function') {
      const canonical = Intl.getCanonicalLocales(tag);
      if (!Array.isArray(canonical) || canonical.length === 0) return false;
    }
  } catch {
    return false;
  }
  return true;
}

/** Validate an explicit stealth User-Agent override (printable ASCII, bounded). */
export function isValidStealthUserAgent(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const ua = value.trim();
  if (ua.length < 1 || ua.length > 512) return false;
  if (ua.startsWith('-')) return false;
  return /^[\x20-\x7E]+$/.test(ua);
}

export interface NoSandboxDecision {
  noSandbox: boolean;
  error?: string;
}

/**
 * Decide whether to pass --no-sandbox.
 *
 * It is only added when CHROME_MCP_BACKGROUND_NO_SANDBOX=1 is set explicitly.
 * Running as root on Linux without that opt-in now fails with an actionable
 * error instead of silently disabling the sandbox.
 */
export function resolveNoSandboxPolicy(
  args: {
    platform?: NodeJS.Platform;
    uid?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): NoSandboxDecision {
  const platform = args.platform ?? process.platform;
  const uid = args.uid ?? process.getuid?.();
  const env = args.env ?? process.env;
  const explicit = env.CHROME_MCP_BACKGROUND_NO_SANDBOX === '1';

  if (platform === 'linux' && uid === 0 && !explicit) {
    return {
      noSandbox: false,
      error:
        'Refusing to launch the background browser as root while Chrome’s sandbox is enabled. ' +
        'Run the bridge as a non-root user, or set CHROME_MCP_BACKGROUND_NO_SANDBOX=1 to explicitly ' +
        'accept running Chrome without its sandbox.',
    };
  }

  return { noSandbox: explicit };
}

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;

/** Validate a named profile; throws with an actionable message when invalid. */
export function normalizeProfileName(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const name = String(value).trim();
  if (!name) return null;
  if (!PROFILE_NAME_PATTERN.test(name)) {
    throw new Error(
      `Invalid profile name "${name}": use 1-32 characters of letters, digits, dot, underscore or dash.`,
    );
  }
  // "." / ".." address the profiles directory itself or its parent, and a
  // trailing dot is silently stripped on Windows, so both escape the intended
  // ~/.config/chrome-mcp-plus/profiles/<name> target. Reject them outright.
  if (/^\.+$/.test(name) || name.endsWith('.')) {
    throw new Error(`Invalid profile name "${name}": names may not be all dots or end with a dot.`);
  }
  return name;
}

/** Directory for a named persistent profile. */
export function resolveNamedProfileDir(name: string): string {
  const root = join(homedir(), '.config', 'chrome-mcp-plus', 'profiles');
  const resolvedRoot = resolvePath(root);
  const dir = resolvePath(join(root, name));
  // Defense in depth: even if a caller bypasses normalizeProfileName, the
  // resolved directory must stay a child of the profiles root.
  if (dir === resolvedRoot || !dir.startsWith(resolvedRoot + sep)) {
    throw new Error(`Invalid profile name "${name}": resolves outside the profiles directory.`);
  }
  return dir;
}

export function resolveBackgroundProfileDir(
  mode: BackgroundBrowserMode,
  options: Pick<BackgroundBrowserOptions, 'profileDir' | 'regularProfileDir'>,
): string {
  if (mode === 'regular') {
    const explicit = options.regularProfileDir?.trim();
    if (explicit) return explicit;
    return join(homedir(), '.config', 'chrome-mcp-plus', 'regular-profile');
  }
  const explicit = options.profileDir?.trim();
  if (explicit) return explicit;
  return join(tmpdir(), 'chrome-mcp-plus', 'background-profile');
}

/** Short, filesystem-safe token derived from an instance id. */
function shortInstanceToken(instanceId: string): string {
  const cleaned = instanceId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8);
  return cleaned || 'unknown';
}

/** Filesystem-safe directory name for a managed temporary instance. */
function safeInstanceDirName(instanceId: string): string {
  const cleaned = instanceId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64);
  if (!cleaned || /^\.+$/.test(cleaned)) return 'instance';
  return cleaned;
}

export interface ManagedProfileOptions {
  instanceId: string;
  /** Retain the profile after destruction (persistent, unnamed). */
  retainProfile?: boolean;
  /** Named profile: persistent and always retained. */
  profile?: string | null;
}

/**
 * Resolve the profile directory for a bridge-managed instance.
 *
 * - named profile -> ~/.config/chrome-mcp-plus/profiles/<name> (retained)
 * - retained, unnamed -> ~/.config/chrome-mcp-plus/profiles/instance-<id8>
 * - otherwise -> <tmpdir>/chrome-mcp-plus/instances/<instanceId> (temporary)
 *
 * Legacy callers that do not provide an instanceId keep using
 * `resolveBackgroundProfileDir` unchanged.
 */
export function resolveManagedProfileDir(options: ManagedProfileOptions): string {
  const named = normalizeProfileName(options.profile);
  if (named) return resolveNamedProfileDir(named);
  if (options.retainProfile) {
    return join(
      homedir(),
      '.config',
      'chrome-mcp-plus',
      'profiles',
      `instance-${shortInstanceToken(options.instanceId)}`,
    );
  }
  return join(managedInstancesRoot(), safeInstanceDirName(options.instanceId));
}

/**
 * True when `dir` is a child of the bridge-owned temporary instances root.
 * The root itself is never considered removable.
 */
export function isManagedTemporaryProfileDir(
  dir: string | null | undefined,
  root: string = managedInstancesRoot(),
): boolean {
  if (!dir) return false;
  const resolvedRoot = resolvePath(root);
  const target = resolvePath(dir);
  if (target === resolvedRoot) return false;
  return target.startsWith(resolvedRoot + sep);
}

/** True when this instance's profile should be deleted on destruction. */
export function shouldRemoveBackgroundProfile(input: {
  profileDir: string | null | undefined;
  profileName: string | null;
  retainProfile?: boolean;
  root?: string;
}): boolean {
  if (!input.profileDir) return false;
  if (input.profileName) return false; // named profiles are always retained
  if (input.retainProfile) return false;
  return isManagedTemporaryProfileDir(input.profileDir, input.root);
}

/**
 * Best-effort recursive removal of a managed temporary profile. Never throws
 * and never touches paths outside the managed instances root.
 */
export function removeManagedTemporaryProfileDir(
  dir: string | null | undefined,
  root: string = managedInstancesRoot(),
): boolean {
  if (!isManagedTemporaryProfileDir(dir, root)) return false;
  try {
    rmSync(dir as string, { recursive: true, force: true, maxRetries: 2 });
    return true;
  } catch {
    return false;
  }
}

export function resolveBackgroundHeadless(
  mode: BackgroundBrowserMode,
  options: Pick<BackgroundBrowserOptions, 'headless'>,
  override?: boolean,
): boolean {
  if (override !== undefined) return override;
  if (options.headless !== undefined) return options.headless;
  // Regular mode is a normal, visible window so the user can sign in.
  return mode !== 'regular';
}

export function resolveBackgroundIdleMs(
  mode: BackgroundBrowserMode,
  options: Pick<BackgroundBrowserOptions, 'idleTimeoutMs'>,
): number {
  if (options.idleTimeoutMs !== undefined) return options.idleTimeoutMs;
  // A visible regular browser may be used by hand; do not close it while idle.
  return mode === 'regular' ? 0 : DEFAULT_PRIVATE_IDLE_MS;
}

/**
 * Platform-specific browser install locations (without PATH lookup or the
 * explicit CHROME_MCP_BROWSER_PATH override). Shared by browser discovery and
 * `doctor` so the two lists cannot drift apart.
 */
export function knownBrowserExecutablePaths(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const list: string[] = [];
  if (platform === 'win32') {
    const programFiles = env.PROGRAMFILES || 'C:\\Program Files';
    const programFilesX86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || '';
    list.push(
      join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (platform === 'darwin') {
    list.push(
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    // Branded Chrome builds may refuse --load-extension; Chromium / Chrome for
    // Testing are preferred for the silent background instance.
    list.push(
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/microsoft-edge',
    );
  }
  return list.filter((path): path is string => !!path);
}

function candidateBrowserPaths(): string[] {
  const env = process.env.CHROME_MCP_BROWSER_PATH?.trim();
  const list: string[] = env ? [env] : [];
  list.push(...knownBrowserExecutablePaths(process.platform, process.env));
  return list;
}

function candidateExtensionPaths(): string[] {
  const env = process.env.CHROME_MCP_EXTENSION_PATH?.trim();
  const cwd = process.cwd();
  const scriptDir = dirname(process.argv[1] || cwd);
  const list: string[] = [];
  if (env) list.push(env);
  list.push(
    join(cwd, 'app', 'chrome-extension', '.output', 'chrome-mv3'),
    join(cwd, 'extension'),
    join(scriptDir, 'extension'),
    join(scriptDir, '..', 'extension'),
    join(homedir(), '.config', 'chrome-mcp-plus', 'extension'),
    join(homedir(), 'apps', 'chrome-mcp-plus'),
    join(homedir(), 'apps', 'chrome-mcp-plus', 'extension'),
    join(homedir(), 'chrome-mcp-plus'),
  );
  return list;
}

function isExtensionDir(dir: string): boolean {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return manifest?.manifest_version === 3 && typeof manifest?.action === 'object';
  } catch {
    return false;
  }
}

function findBrowserPath(explicit?: string): string | null {
  if (explicit && existsSync(explicit)) return explicit;
  for (const candidate of candidateBrowserPaths()) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function findExtensionPath(explicit?: string): string | null {
  if (explicit && isExtensionDir(explicit)) return explicit;
  for (const candidate of candidateExtensionPaths()) {
    if (isExtensionDir(candidate)) return candidate;
  }
  return null;
}

/**
 * Split NUL-delimited CDP pipe frames. Chrome's `--remote-debugging-pipe`
 * writes one JSON message per `\0` terminator; a chunk may contain several
 * messages or a partial one, so keep the remainder buffered.
 */
export function drainPipeMessages(buffer: string): { messages: string[]; remainder: string } {
  const parts = buffer.split('\0');
  const remainder = parts.pop() ?? '';
  return { messages: parts.filter((part) => part.length > 0), remainder };
}

/**
 * Runtime.evaluate expression that clears the `browserInstanceBackground` flag
 * on a retained instance before it is stopped. Without this, a profile opened
 * by hand later would keep advertising itself as bridge-managed.
 */
export function buildClearBackgroundFlagExpression(): string {
  return `(async () => {
    if (!globalThis.chrome || !chrome.storage || !chrome.storage.local) return false;
    await chrome.storage.local.set({ browserInstanceBackground: false });
    return true;
  })()`;
}

interface PipePendingCall {
  resolve: (value: any) => void;
  reject: (error: any) => void;
  timer?: NodeJS.Timeout;
}

/**
 * Minimal CDP client speaking over the browser's `--remote-debugging-pipe`
 * file descriptors (fd 3 write, fd 4 read). There is no TCP/HTTP listener and
 * therefore no unauthenticated loopback DevTools endpoint.
 */
export class PipeCdpClient {
  private readonly writable: NodeJS.WritableStream;
  private readonly readable: NodeJS.ReadableStream;
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, PipePendingCall>();
  private closed = false;

  constructor(writable: NodeJS.WritableStream, readable: NodeJS.ReadableStream) {
    this.writable = writable;
    this.readable = readable;
    this.readable.on('data', (chunk: Buffer | string) => this.onData(chunk));
    this.readable.on('error', (error: Error) => this.abort(error));
    this.readable.on('close', () => this.abort(new Error('DevTools pipe closed')));
    this.readable.on('end', () => this.markClosed(new Error('DevTools pipe closed')));
    // A browser death surfaces as EPIPE/ECONNRESET on the write side too. Without
    // a listener here the stream error becomes an uncaught exception and can
    // crash the whole bridge; mark the pipe closed and reject pending calls.
    this.writable.on('error', (error: Error) => this.abort(error));
    this.writable.on('close', () => this.abort(new Error('DevTools pipe closed')));
  }

  /** True once close() ran or either side of the underlying pipe closed. */
  get isClosed(): boolean {
    return this.closed || this.writableEndedOrDestroyed() || this.readableEndedOrDestroyed();
  }

  private writableEndedOrDestroyed(): boolean {
    const stream = this.writable as NodeJS.WritableStream & {
      destroyed?: boolean;
      writableEnded?: boolean;
      writableFinished?: boolean;
    };
    return (
      stream.destroyed === true || stream.writableEnded === true || stream.writableFinished === true
    );
  }

  private readableEndedOrDestroyed(): boolean {
    const stream = this.readable as NodeJS.ReadableStream & {
      destroyed?: boolean;
      readableEnded?: boolean;
    };
    return stream.destroyed === true || stream.readableEnded === true;
  }

  private onData(chunk: Buffer | string): void {
    if (this.closed) return;
    // Split on raw NUL bytes before decoding so a multi-byte UTF-8 sequence
    // split across chunks cannot corrupt a frame.
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    this.buffer = this.buffer.length === 0 ? incoming : Buffer.concat([this.buffer, incoming]);
    let start = 0;
    for (;;) {
      const end = this.buffer.indexOf(0, start);
      if (end === -1) break;
      const raw = this.buffer.subarray(start, end).toString('utf8');
      start = end + 1;
      if (raw) this.handleMessage(raw);
    }
    if (start > 0) this.buffer = this.buffer.subarray(start);
  }

  private handleMessage(raw: string): void {
    let message: any;
    try {
      message = JSON.parse(raw);
    } catch {
      return; // Ignore malformed frames rather than tearing down the pipe.
    }
    if (typeof message?.id !== 'number') return;
    const entry = this.pending.get(message.id);
    if (!entry) return;
    this.pending.delete(message.id);
    if (entry.timer) clearTimeout(entry.timer);
    if (message.error) {
      entry.reject(new Error(JSON.stringify(message.error)));
    } else {
      entry.resolve(message.result);
    }
  }

  /**
   * Send a CDP command and resolve with its result. `sessionId` targets a
   * flattened target session; `timeoutMs` bounds the wait for a reply.
   */
  send<T = any>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 0,
  ): Promise<T> {
    if (this.isClosed) return Promise.reject(new Error('DevTools pipe is closed'));
    const id = this.nextId++;
    const message: Record<string, unknown> = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise<T>((resolve, reject) => {
      const entry: PipePendingCall = { resolve, reject };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${method}`));
        }, timeoutMs);
        entry.timer.unref?.();
      }
      this.pending.set(id, entry);
      try {
        if (this.isClosed) throw new Error('DevTools pipe is closed');
        this.writable.write(`${JSON.stringify(message)}\0`, (error?: Error | null) => {
          if (!error) return;
          // Asynchronous write failure (e.g. EPIPE) rejects pending calls and
          // marks the pipe unusable instead of leaking an unhandled error.
          this.abort(error);
        });
      } catch (error) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        reject(error);
      }
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error('DevTools pipe closed'));
    try {
      if (!this.writableEndedOrDestroyed()) this.writable.end?.();
    } catch {
      // ignore
    }
    try {
      (this.readable as any).destroy?.();
    } catch {
      // ignore
    }
    try {
      if (!this.writableEndedOrDestroyed()) (this.writable as any).destroy?.();
    } catch {
      // ignore
    }
  }

  /** Mark closed and reject all pending calls; safe to call repeatedly. */
  private abort(error: Error): void {
    const wasClosed = this.closed;
    this.closed = true;
    this.failAll(error);
    if (!wasClosed) {
      try {
        (this.readable as any).destroy?.();
      } catch {
        // ignore
      }
    }
  }

  private markClosed(error: Error): void {
    this.closed = true;
    this.failAll(error);
  }

  private failAll(error: Error): void {
    for (const [, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}

export interface BackgroundBrowserLaunchArgsOptions {
  extensionPath: string;
  profileDir: string;
  headless: boolean;
  noSandbox?: boolean;
  windowSize?: string;
  /** Opt-in anti-detection hardening (default false keeps legacy args). */
  stealth?: boolean;
  /** Stealth timezone; applied to the child env as TZ (POSIX). */
  timezone?: string;
  /** Stealth locale; applied as --lang / --accept-lang. */
  locale?: string;
  /** Explicit stealth User-Agent override. */
  userAgent?: string;
  /** Chrome major version used to build a realistic headless UA. */
  chromeMajorVersion?: string | null;
  /** Platform used to pick the UA platform token (defaults to process.platform). */
  platform?: NodeJS.Platform;
  /** RNG for stealth window-size selection (injectable for tests). */
  random?: () => number;
}

/** Common desktop window sizes used to avoid a fixed 1280x800 fingerprint. */
export const STEALTH_WINDOW_SIZES = [
  [1280, 800],
  [1366, 768],
  [1440, 900],
  [1536, 864],
  [1920, 1080],
] as const;

/** Fallback Chrome major when the binary version cannot be detected. */
export const DEFAULT_STEALTH_CHROME_MAJOR = '131';

/** Pick a stealth window size; deterministic when `random` is supplied. */
export function pickStealthWindowSize(random: () => number = Math.random): string {
  const value = random();
  const index = Number.isFinite(value)
    ? Math.min(
        STEALTH_WINDOW_SIZES.length - 1,
        Math.max(0, Math.floor(value * STEALTH_WINDOW_SIZES.length)),
      )
    : 0;
  const [width, height] = STEALTH_WINDOW_SIZES[index];
  return `${width},${height}`;
}

/**
 * Realistic Chrome UA without the HeadlessChrome token. Pass the detected
 * browser major so the UA string matches UA-CH brands reported by the binary.
 */
export function buildStealthUserAgent(
  options: { chromeMajorVersion?: string | null; platform?: NodeJS.Platform } = {},
): string {
  const platform = options.platform ?? process.platform;
  const major = /^\d+$/.test(String(options.chromeMajorVersion ?? ''))
    ? String(options.chromeMajorVersion)
    : DEFAULT_STEALTH_CHROME_MAJOR;
  const platformToken =
    platform === 'win32'
      ? 'Windows NT 10.0; Win64; x64'
      : platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * Infer a browser major from adjacent versioned install directories
 * (e.g. `.../Application/150.0.7339.16/chrome.exe` or Chrome's versioned
 * subfolder next to `Application/chrome.exe`). Works cross-platform and avoids
 * spawning the browser on Windows, where `--version` opens a window/prints
 * nothing useful.
 */
export function inferBrowserMajorFromInstallDir(browserPath: string): string | null {
  const looksLikeVersion = (name: string): boolean => /^(\d+)\.\d+\.\d+(?:\.\d+)?$/.test(name);
  const majored = (name: string): string | null => {
    const match = /^(\d+)\./.exec(name);
    return match ? match[1] : null;
  };
  try {
    const dir = dirname(browserPath);
    const ownName = basename(dir);
    if (looksLikeVersion(ownName)) return majored(ownName);
    const entries = readdirSync(dir, { withFileTypes: true });
    const versions = entries
      .filter((entry) => entry.isDirectory() && looksLikeVersion(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => {
        const pa = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
        const pb = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
        for (let index = 0; index < Math.max(pa.length, pb.length); index++) {
          const delta = (pa[index] ?? 0) - (pb[index] ?? 0);
          if (delta !== 0) return delta;
        }
        return 0;
      });
    const newest = versions[versions.length - 1];
    return newest ? majored(newest) : null;
  } catch {
    return null;
  }
}

interface DetectBrowserVersionDeps {
  /** Process env to strip before launching the probe (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  /** Platform override for tests (defaults to process.platform). */
  platform?: NodeJS.Platform;
  /** spawnSync override for tests. */
  spawnSync?: typeof spawnSync;
}

const browserMajorVersionCache = new Map<string, string | null>();

/** Clear the cached major-version probe results (tests / explicit refresh). */
export function clearBrowserMajorVersionCache(): void {
  browserMajorVersionCache.clear();
}

/** Best-effort browser major detection via `--version` (or Windows metadata). */
export function detectBrowserMajorVersion(
  browserPath: string,
  deps: DetectBrowserVersionDeps = {},
): string | null {
  const platform = deps.platform ?? process.platform;
  const cacheKey = `${platform}:${browserPath}`;
  if (browserMajorVersionCache.has(cacheKey)) {
    return browserMajorVersionCache.get(cacheKey) ?? null;
  }

  const parseVersion = (text: string): string | null => {
    const match = /(\d+)\.\d+\.\d+/.exec(text);
    return match ? match[1] : null;
  };
  const spawnFn = deps.spawnSync ?? spawnSync;
  // Never leak CHROME_MCP_* (including the pairing token) into the probe process.
  const probeEnv = buildBackgroundBrowserEnv(deps.env ?? process.env);
  let detected: string | null = null;

  if (platform === 'win32') {
    detected = inferBrowserMajorFromInstallDir(browserPath);
    if (!detected) {
      try {
        const escaped = browserPath.replace(/'/g, "''");
        const script = `$ErrorActionPreference='SilentlyContinue'; (Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`;
        const result = spawnFn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', script],
          {
            encoding: 'utf8',
            timeout: 3000,
            env: probeEnv,
          },
        );
        detected = parseVersion(`${result.stdout ?? ''} ${result.stderr ?? ''}`);
      } catch {
        detected = null;
      }
    }
  } else {
    detected = inferBrowserMajorFromInstallDir(browserPath);
    if (!detected) {
      try {
        const result = spawnFn(browserPath, ['--version'], {
          encoding: 'utf8',
          timeout: 3000,
          env: probeEnv,
        });
        detected = parseVersion(`${result.stdout ?? ''} ${result.stderr ?? ''}`);
      } catch {
        detected = null;
      }
    }
  }

  browserMajorVersionCache.set(cacheKey, detected);
  return detected;
}

/**
 * Match headless's emulated desktop screen to the selected window size so
 * `screen.width/height` (and avail*) are not stuck at 800x600 while
 * `innerWidth/Height` reflect another preset.
 */
export function stealthScreenInfoForWindowSize(windowSize: string): string | null {
  const match = /^(\d{2,5}),(\d{2,5})$/.exec(windowSize.trim());
  if (!match) return null;
  return `{${match[1]}x${match[2]}}`;
}

/**
 * Build the managed browser's command line.
 *
 * DevTools is exposed over `--remote-debugging-pipe` (stdio fd 3/4) rather than
 * `--remote-debugging-port`. A pipe has no loopback TCP/HTTP listener, so a
 * co-located process cannot drive the browser or read the pairing token that
 * the bridge seeds during bootstrap.
 *
 * Stealth mode (opt-in) additionally drops `--disable-gpu`, removes the
 * HeadlessChrome UA token (headless only), randomizes the default window size,
 * adds `--disable-blink-features=AutomationControlled` and applies locale
 * flags. The timezone itself is applied through the child env TZ (POSIX).
 * `--user-agent`, `--lang` and `--accept-lang` are headless/stealth flags;
 * branded Chrome may also ignore `--load-extension` regardless of stealth.
 */
export function buildBackgroundBrowserArgs(options: BackgroundBrowserLaunchArgsOptions): string[] {
  const stealth = options.stealth === true;
  const windowSize =
    options.windowSize ?? (stealth ? pickStealthWindowSize(options.random) : '1280,800');
  const stealthArgs: string[] = [];
  if (stealth) {
    stealthArgs.push('--disable-blink-features=AutomationControlled');
    if (options.headless) {
      const screenInfo = stealthScreenInfoForWindowSize(windowSize);
      if (screenInfo) {
        stealthArgs.push(`--screen-info=${screenInfo}`);
      }
    }
    if (options.locale) {
      stealthArgs.push(`--lang=${options.locale}`, `--accept-lang=${options.locale}`);
    }
    if (options.headless) {
      const userAgent =
        options.userAgent ??
        buildStealthUserAgent({
          chromeMajorVersion: options.chromeMajorVersion,
          platform: options.platform,
        });
      stealthArgs.push(`--user-agent=${userAgent}`);
    } else if (options.userAgent) {
      stealthArgs.push(`--user-agent=${options.userAgent}`);
    }
  }
  const args = [
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-features=Translate,MediaRouter,OptimizationHints,DisableLoadExtensionCommandLineSwitch',
    '--metrics-recording-only',
    '--no-pings',
    '--password-store=basic',
    '--use-mock-keychain',
    ...(stealth ? [] : ['--disable-gpu']),
    '--remote-debugging-pipe',
    `--user-data-dir=${options.profileDir}`,
    `--load-extension=${options.extensionPath}`,
    `--disable-extensions-except=${options.extensionPath}`,
    `--window-size=${windowSize}`,
    ...stealthArgs,
    'about:blank',
  ];
  if (options.headless) args.unshift('--headless=new');
  if (options.noSandbox) args.unshift('--no-sandbox');
  return args;
}

interface PipeTargetInfo {
  targetId: string;
  type: string;
  url: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class BackgroundBrowser implements BackgroundBrowserController {
  /** Stable identity, shared with the extension via storage. */
  readonly instanceId: string;
  private readonly options: BackgroundBrowserOptions;
  private readonly log: (message: string) => void;
  /** Explicit instanceId supplied by a manager (enables managed profiles). */
  private readonly managed: boolean;
  private readonly retainProfile: boolean;
  private readonly aliasOverride: string | null;
  private child: ChildProcess | null = null;
  private pipe: PipeCdpClient | null = null;
  private state: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed' = 'stopped';
  private startPromise: Promise<boolean> | null = null;
  private browserPath: string | null = null;
  private extensionPath: string | null = null;
  private profileDir: string | null = null;
  private startedAt: number | null = null;
  private lastUsedAt: number | null = null;
  private lastError: string | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private stderrTail = '';
  /** Mode/visibility/profile of the current (or next) start. */
  private currentMode: BackgroundBrowserMode;
  private currentHeadless: boolean;
  private currentProfile: string | null = null;
  private currentStealth: boolean;
  private currentTimezone: string | null;
  private currentLocale: string | null;
  private currentUserAgent: string | null;
  /** After a failed start, do not retry on every tool call. */
  private retryAfter = 0;
  /** Guards against a stale start() catch killing a replacement child. */
  private startGeneration = 0;
  /** True when the managed temporary profile was deleted after exit. */
  private profileRemoved = false;
  /** True when the current profile comes from a legacy explicit CLI path. */
  private legacyProfileActive = false;
  /** Child handed to beginDispose(), finished by finishDispose(). */
  private disposingChild: ChildProcess | null = null;
  /** One-shot latch so onExit fires at most once per life. */
  private exitNotified = false;
  /** Shared idempotent stop() promise while a stop is in flight. */
  private stopPromise: Promise<void> | null = null;
  /** Child that outlived the bounded stop window; blocks profile deletion. */
  private deferredChild: ChildProcess | null = null;

  constructor(options: BackgroundBrowserOptions) {
    this.options = options;
    this.log = options.log ?? ((message) => console.log(message));
    const explicitId = typeof options.instanceId === 'string' ? options.instanceId.trim() : '';
    this.instanceId = explicitId || randomUUID();
    this.managed = explicitId.length > 0;
    this.retainProfile = options.retainProfile === true;
    const alias = typeof options.alias === 'string' ? options.alias.trim() : '';
    this.aliasOverride = alias ? alias.slice(0, 40) : null;
    this.currentMode = normalizeBackgroundMode(options.mode);
    this.currentHeadless = resolveBackgroundHeadless(this.currentMode, options);
    this.currentStealth = options.stealth === true;
    this.currentTimezone =
      typeof options.timezone === 'string' ? options.timezone.trim() || null : null;
    this.currentLocale = typeof options.locale === 'string' ? options.locale.trim() || null : null;
    this.currentUserAgent =
      typeof options.userAgent === 'string' ? options.userAgent.trim() || null : null;
  }

  get enabled(): boolean {
    return this.options.enabled;
  }

  /** Effective human alias (explicit override or mode/profile default). */
  private effectiveAlias(): string {
    if (this.aliasOverride) return this.aliasOverride;
    if (this.currentProfile) return `常规浏览器: ${this.currentProfile}`.slice(0, 40);
    return this.currentMode === 'regular' ? '常规浏览器' : '后台浏览器';
  }

  /** Explicit retained profile from the legacy CLI flags, if configured. */
  private legacyProfileDirForMode(): string | null {
    const raw =
      this.currentMode === 'regular'
        ? this.options.legacyRegularProfileDir
        : this.options.legacyProfileDir;
    const value = typeof raw === 'string' ? raw.trim() : '';
    return value || null;
  }

  /** True when the profile survives destruction. */
  private isProfileRetained(): boolean {
    if (this.currentProfile) return true;
    if (this.retainProfile) return true;
    if (this.legacyProfileActive) return true;
    // Legacy (non-managed) private profiles are never auto-deleted.
    return !this.managed;
  }

  /** Keyed where available; legacy predicates simply ignore the argument. */
  private hasInstance(): boolean {
    return this.managed
      ? this.options.hasBackgroundInstance(this.instanceId)
      : this.options.hasBackgroundInstance();
  }

  status(): ManagedBackgroundBrowserStatus {
    return {
      enabled: this.options.enabled,
      running: this.state === 'running' && !!this.child,
      starting: this.state === 'starting',
      stopping: this.state === 'stopping',
      mode: this.currentMode,
      profileName: this.currentProfile,
      pid: this.child?.pid ?? null,
      devtoolsPort: null,
      browserPath: this.browserPath,
      extensionPath: this.extensionPath,
      profileDir: this.profileDir,
      headless: this.currentHeadless,
      stealth: this.currentStealth,
      timezone: this.currentStealth ? this.currentTimezone : null,
      locale: this.currentStealth ? this.currentLocale : null,
      startedAt: this.startedAt,
      lastUsedAt: this.lastUsedAt,
      lastError: this.lastError,
      instanceId: this.instanceId,
      alias: this.effectiveAlias(),
      profileRetained: this.isProfileRetained(),
      profileRemoved: this.profileRemoved,
    };
  }

  markUsed(): void {
    this.lastUsedAt = Date.now();
  }

  async ensureStarted(
    force = false,
    startOptions: BackgroundBrowserStartOptions = {},
  ): Promise<boolean> {
    if (!this.options.enabled) return false;
    if (this.stopPromise) {
      try {
        await this.stopPromise;
      } catch {
        // A failed stop must not prevent a later start attempt.
      }
    }
    if (!this.options.enabled) return false;

    // With no explicit override, keep the mode the running instance already
    // uses (default routing must not bounce a regular instance back to private).
    const running = this.state === 'running' || this.state === 'starting';
    const explicitMode = startOptions.mode !== undefined;
    const profile = normalizeProfileName(
      startOptions.profile !== undefined
        ? startOptions.profile
        : running
          ? this.currentProfile
          : null,
    );
    // A named profile is persistent by definition, so it selects regular mode
    // unless visibility is overridden per start.
    const mode = normalizeBackgroundMode(
      startOptions.mode ?? (profile ? 'regular' : running ? this.currentMode : this.options.mode),
    );
    // Inherit visibility only when the mode itself is inherited. Switching mode
    // explicitly uses that mode's default (regular = visible) unless overridden.
    const inheritedHeadless = !explicitMode && running ? this.currentHeadless : undefined;
    const headless = resolveBackgroundHeadless(
      mode,
      this.options,
      startOptions.headless ?? inheritedHeadless,
    );
    const runningNow = this.state === 'running' || this.state === 'starting';
    const stealth =
      startOptions.stealth !== undefined
        ? startOptions.stealth === true
        : runningNow
          ? this.currentStealth
          : this.options.stealth === true;
    const pickStealthValue = (
      explicit: string | undefined,
      current: string | null,
      fallback: string | undefined,
    ): string | null => {
      const raw =
        explicit !== undefined ? explicit : runningNow ? (current ?? undefined) : fallback;
      return typeof raw === 'string' ? raw.trim() || null : null;
    };
    const timezone = pickStealthValue(
      startOptions.timezone,
      this.currentTimezone,
      this.options.timezone,
    );
    const locale = pickStealthValue(startOptions.locale, this.currentLocale, this.options.locale);
    const userAgent = pickStealthValue(
      startOptions.userAgent,
      this.currentUserAgent,
      this.options.userAgent,
    );

    // A different mode/visibility/profile needs a fresh process: separate
    // profile and headless flag. Stop the current one before starting the new one.
    const modeChanged =
      (this.state === 'running' || this.state === 'starting') &&
      (mode !== this.currentMode ||
        headless !== this.currentHeadless ||
        profile !== this.currentProfile ||
        stealth !== this.currentStealth ||
        (stealth && timezone !== this.currentTimezone) ||
        (stealth && locale !== this.currentLocale) ||
        (stealth && userAgent !== this.currentUserAgent));
    if (modeChanged) {
      await this.stop('mode_change');
      await this.waitForBackgroundSocketGone();
    }
    this.currentMode = mode;
    this.currentHeadless = headless;
    this.currentProfile = profile;
    this.currentStealth = stealth;
    this.currentTimezone = timezone;
    this.currentLocale = locale;
    this.currentUserAgent = userAgent;

    // Fast path: this controller actually owns a live process and its own
    // instance is connected. Requiring `running`/`starting` avoids returning
    // true off a different (or leftover) background socket after a crash.
    if (
      !modeChanged &&
      (this.state === 'running' || this.state === 'starting') &&
      this.hasInstance()
    ) {
      this.markUsed();
      return true;
    }
    if (force) this.retryAfter = 0;
    if (Date.now() < this.retryAfter) return false;
    if (this.state === 'running' && this.child) {
      // Process is alive but the extension has not connected yet. Try to
      // bootstrap once more, then restart if it still fails.
      try {
        await this.bootstrap();
        if (this.hasInstance()) {
          this.markUsed();
          return true;
        }
      } catch (error: any) {
        this.log(`${LOG_PREFIX} Bootstrap failed: ${error?.message || error}`);
      }
      await this.stop('unresponsive');
    }
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.start().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  private async start(): Promise<boolean> {
    if (!this.options.enabled) return false;
    const generation = ++this.startGeneration;
    this.state = 'starting';
    this.lastError = null;
    this.exitNotified = false;
    this.profileRemoved = false;
    this.legacyProfileActive = false;
    try {
      const browserPath = findBrowserPath(this.options.browserPath);
      if (!browserPath) {
        throw new Error(
          'No Chrome/Chromium executable found. Set CHROME_MCP_BROWSER_PATH to chrome.exe / chrome / chromium.',
        );
      }
      const extensionPath = findExtensionPath(this.options.extensionPath);
      if (!extensionPath) {
        throw new Error(
          'Unpacked extension directory not found. Set CHROME_MCP_EXTENSION_PATH to the folder containing manifest.json.',
        );
      }
      this.browserPath = browserPath;
      this.extensionPath = extensionPath;

      const legacyProfileDir = this.managed ? this.legacyProfileDirForMode() : null;
      const profileDir = this.currentProfile
        ? resolveNamedProfileDir(this.currentProfile)
        : legacyProfileDir
          ? resolvePath(legacyProfileDir)
          : this.managed
            ? resolveManagedProfileDir({
                instanceId: this.instanceId,
                retainProfile: this.retainProfile,
                profile: null,
              })
            : resolveBackgroundProfileDir(this.currentMode, this.options);
      this.legacyProfileActive = !!legacyProfileDir && !this.currentProfile;
      mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      this.profileDir = profileDir;

      const headless = this.currentHeadless;
      if (
        !headless &&
        process.platform === 'linux' &&
        !process.env.DISPLAY &&
        !process.env.WAYLAND_DISPLAY
      ) {
        throw new Error(
          'Regular (visible) mode requires a desktop session, but DISPLAY/WAYLAND_DISPLAY is not set. ' +
            'Pass headless:true for a headless regular instance, or run the bridge in a graphical session.',
        );
      }
      const sandbox = resolveNoSandboxPolicy({ env: process.env });
      if (sandbox.error) throw new Error(sandbox.error);

      const stealth = this.currentStealth;
      const args = buildBackgroundBrowserArgs({
        extensionPath,
        profileDir,
        headless,
        noSandbox: sandbox.noSandbox,
        stealth,
        timezone: this.currentTimezone ?? undefined,
        locale: this.currentLocale ?? undefined,
        userAgent: this.currentUserAgent ?? undefined,
        chromeMajorVersion: stealth ? detectBrowserMajorVersion(browserPath) : undefined,
      });

      this.log(
        `${LOG_PREFIX} Launching ${browserPath} (${this.currentMode}, ${headless ? 'headless' : 'headed'}${stealth ? ', stealth' : ''}, pipe)`,
      );
      // TZ must be set on the child env (the --lang flag does not change the
      // JS timezone). Chrome on Windows does not honor TZ; callers can still
      // rely on the CDP-level timezone if they need it there.
      const spawnEnv = buildBackgroundBrowserSpawnEnv(process.env, {
        stealth,
        timezone: this.currentTimezone,
      });
      const child = spawn(browserPath, args, {
        stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
        detached: false,
        // Never hand CHROME_MCP_* (including the pairing token) to the browser.
        env: spawnEnv,
      });
      this.child = child;
      child.stderr?.on('data', (chunk) => {
        const text = String(chunk);
        this.stderrTail = (this.stderrTail + text).slice(-4000);
      });
      child.on('exit', (code, signal) => {
        if (this.child !== child) return;
        this.log(`${LOG_PREFIX} Exited (code=${code}, signal=${signal})`);
        this.child = null;
        this.closePipe();
        this.clearIdleTimer();
        if (this.state === 'stopping') {
          // stop() is awaiting this exit and owns final state/cleanup/notify.
          return;
        }
        this.state = 'stopped';
        // Unexpected exit: remove a temporary profile now that the process is
        // gone, then let the owner know the instance disappeared.
        void this.removeTemporaryProfileWithRetries();
        this.notifyExit('crash');
      });
      child.on('error', (error) => {
        this.log(`${LOG_PREFIX} Spawn error: ${error.message}`);
      });

      // fd 3 = write to Chrome, fd 4 = read from Chrome (CDP over a pipe).
      const pipeWrite = child.stdio[3];
      const pipeRead = child.stdio[4];
      if (!pipeWrite || !pipeRead) {
        throw new Error('Failed to open the background browser DevTools pipe');
      }
      const client = new PipeCdpClient(
        pipeWrite as unknown as NodeJS.WritableStream,
        pipeRead as unknown as NodeJS.ReadableStream,
      );
      this.pipe = client;
      await this.waitForPipeReady(client, DEVTOOLS_TIMEOUT_MS);
      await this.bootstrap();
      const connected = await this.waitForInstance(CONNECT_TIMEOUT_MS);
      if (!connected) {
        throw new Error(
          'Background browser started but the extension did not connect. ' +
            'Check that the extension folder matches this build and the pairing token is correct.',
        );
      }
      if (generation !== this.startGeneration) {
        this.log(`${LOG_PREFIX} Ignoring stale start completion (generation ${generation})`);
        return false;
      }
      this.state = 'running';
      this.startedAt = Date.now();
      this.markUsed();
      this.startIdleTimer();
      this.log(`${LOG_PREFIX} Ready (devtools pipe)`);
      return true;
    } catch (error: any) {
      this.lastError = error?.message || String(error);
      this.log(`${LOG_PREFIX} Start failed: ${this.lastError}`);
      if (this.stderrTail) this.log(`${LOG_PREFIX} stderr: ${this.stderrTail.slice(-800)}`);
      // A newer start superseded this one (e.g. stop/reconfigure during
      // 'starting'); do not tear down the replacement child.
      if (generation !== this.startGeneration) {
        this.log(`${LOG_PREFIX} Ignoring stale start failure (generation ${generation})`);
        return false;
      }
      await this.stop('start_failed');
      this.state = 'failed';
      this.retryAfter = Date.now() + 60_000;
      return false;
    }
  }

  /** Wait until Chrome answers on the DevTools pipe. */
  private async waitForPipeReady(client: PipeCdpClient, timeoutMs: number): Promise<void> {
    const started = Date.now();
    let lastError: unknown = null;
    while (Date.now() - started < timeoutMs) {
      // Fail fast if stop() replaced/closed this pipe while we were waiting:
      // looping the full 20s against a dead client just delays teardown.
      if (this.pipe !== client || client.isClosed) {
        throw new Error('DevTools pipe was closed or replaced while waiting for the browser');
      }
      try {
        await client.send('Browser.getVersion', {}, undefined, PIPE_CONTROL_TIMEOUT_MS);
        return;
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw new Error(
      `Timed out waiting for the background browser DevTools pipe: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
    );
  }

  private closePipe(): void {
    const pipe = this.pipe;
    this.pipe = null;
    try {
      pipe?.close();
    } catch {
      // ignore
    }
  }

  private async listTargets(client: PipeCdpClient): Promise<PipeTargetInfo[]> {
    const result = await client.send<{ targetInfos?: PipeTargetInfo[] }>(
      'Target.getTargets',
      {},
      undefined,
      PIPE_CONTROL_TIMEOUT_MS,
    );
    return Array.isArray(result?.targetInfos) ? result.targetInfos : [];
  }

  private async createTarget(client: PipeCdpClient, url: string): Promise<string | null> {
    try {
      const result = await client.send<{ targetId?: string }>(
        'Target.createTarget',
        { url },
        undefined,
        PIPE_CONTROL_TIMEOUT_MS,
      );
      return typeof result?.targetId === 'string' ? result.targetId : null;
    } catch {
      return null;
    }
  }

  private async closeTarget(client: PipeCdpClient, targetId: string): Promise<void> {
    try {
      await client.send('Target.closeTarget', { targetId }, undefined, PIPE_CONTROL_TIMEOUT_MS);
    } catch {
      // Target may already be gone.
    }
  }

  /** Attach to a target and evaluate an expression in its page context. */
  private async evaluateInTarget(
    client: PipeCdpClient,
    targetId: string,
    expression: string,
  ): Promise<any> {
    const attached = await client.send<{ sessionId?: string }>(
      'Target.attachToTarget',
      { targetId, flatten: true },
      undefined,
      PIPE_CONTROL_TIMEOUT_MS,
    );
    const sessionId = attached?.sessionId;
    if (!sessionId) throw new Error('Could not attach to the extension page target');
    try {
      await client.send('Runtime.enable', {}, sessionId, PIPE_CONTROL_TIMEOUT_MS);
      const result = await client.send<any>(
        'Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true, userGesture: true },
        sessionId,
        PIPE_CONTROL_TIMEOUT_MS,
      );
      if (result?.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result?.result?.value;
    } finally {
      try {
        await client.send(
          'Target.detachFromTarget',
          { sessionId },
          undefined,
          PIPE_CONTROL_TIMEOUT_MS,
        );
      } catch {
        // ignore
      }
    }
  }

  /**
   * Best-effort: clear the retained instance's `browserInstanceBackground`
   * flag while the DevTools pipe is still alive. The whole sequence is bounded
   * by one deadline so a wedged browser can never block stop(); all failures
   * are swallowed.
   */
  private async clearBackgroundFlagBestEffort(): Promise<void> {
    const client = this.pipe;
    if (!client) return;
    await Promise.race([
      this.clearBackgroundFlagOnTargets(client).catch(() => undefined),
      delay(RETAINED_FLAG_CLEAR_TIMEOUT_MS),
    ]);
  }

  private async clearBackgroundFlagOnTargets(client: PipeCdpClient): Promise<void> {
    const extensionPrefix = `chrome-extension://${RELEASE_EXTENSION_ID}/`;
    const expression = buildClearBackgroundFlagExpression();
    const targets = await this.listTargets(client);
    // After bootstrap the extension page is closed and only the service_worker
    // remains, so accept either role as the storage context.
    const existing = targets.find(
      (target) =>
        (target.type === 'page' || target.type === 'service_worker') &&
        target.url.startsWith(extensionPrefix),
    );
    if (existing) {
      await this.evaluateInTarget(client, existing.targetId, expression);
      return;
    }
    // No extension page or worker is exposed: create a temporary popup page,
    // clear the flag there, then close it again (a retained profile opened by
    // hand must not keep advertising itself as bridge-managed).
    const url = `${extensionPrefix}popup.html`;
    const targetId = await this.createTarget(client, url);
    if (!targetId) return;
    try {
      await this.evaluateInTarget(client, targetId, expression);
    } finally {
      await this.closeTarget(client, targetId);
    }
  }

  private async bootstrap(): Promise<void> {
    const client = this.pipe;
    if (!client) throw new Error('DevTools pipe is not available');
    const extensionPrefix = `chrome-extension://${RELEASE_EXTENSION_ID}/`;
    let targets = await this.listTargets(client);
    // Branded Chrome builds can silently ignore --load-extension. Wait briefly,
    // then fail with an actionable message instead of evaluating in an error page.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (targets.some((target) => target.url.startsWith(extensionPrefix))) break;
      await delay(150);
      targets = await this.listTargets(client);
    }
    if (!targets.some((target) => target.url.startsWith(extensionPrefix))) {
      throw new Error(
        'The background browser did not load the ChromaBridge extension. ' +
          'Branded Chrome/Edge builds may ignore --load-extension; use Chromium or Chrome for Testing ' +
          '(set CHROME_MCP_BROWSER_PATH).',
      );
    }
    let page = targets.find(
      (target) => target.type === 'page' && target.url.startsWith(extensionPrefix),
    );
    if (!page) {
      const url = `chrome-extension://${RELEASE_EXTENSION_ID}/popup.html`;
      const targetId = await this.createTarget(client, url);
      if (targetId) page = { targetId, type: 'page', url };
    }
    if (!page) throw new Error('No extension page target available for pairing');

    // Identity written before connectNative so the extension reports this
    // exact instanceId. Managed instances always own their id; legacy
    // profiles keep their persisted id unless one is absent.
    const alias = this.effectiveAlias();
    const aliasLine =
      this.aliasOverride !== null
        ? `patch.browserInstanceAlias = ${JSON.stringify(alias)};`
        : `if (!stored || !stored.browserInstanceAlias) patch.browserInstanceAlias = ${JSON.stringify(alias)};`;
    const idInPatch = this.managed
      ? `        browserInstanceId: ${JSON.stringify(this.instanceId)},\n`
      : '';
    const idLine = this.managed
      ? ''
      : `if (!stored || !stored.browserInstanceId) patch.browserInstanceId = ${JSON.stringify(this.instanceId)};`;

    const expression = `(async () => {
      if (!globalThis.chrome || !chrome.storage || !chrome.storage.local || !chrome.runtime) {
        return { success: false, error: 'extension APIs unavailable on this page' };
      }
      const stored = await chrome.storage.local.get(['browserInstanceAlias', 'browserInstanceId']);
      const patch = {
        nativePairToken: ${JSON.stringify(this.options.token)},
        nativeServerPort: ${JSON.stringify(this.options.bridgePort)},
        nativeAutoConnectEnabled: true,
        browserInstanceBackground: true,
${idInPatch}      };
      ${aliasLine}
      ${idLine}
      await chrome.storage.local.set(patch);
      const result = await chrome.runtime.sendMessage({
        type: 'connectNative',
        port: ${JSON.stringify(this.options.bridgePort)},
        token: ${JSON.stringify(this.options.token)},
      });
      return result;
    })()`;
    let paired = false;
    let lastResult: any = null;
    // A just-restarted profile can expose an extension page before the
    // extension's JS context (chrome.storage/runtime) is ready. Re-evaluate a
    // few times instead of failing the whole start.
    for (let attempt = 0; attempt < 10 && !paired; attempt++) {
      if (attempt > 0) {
        await delay(200);
        const fresh = (await this.listTargets(client)).find(
          (target) => target.type === 'page' && target.url.startsWith(extensionPrefix),
        );
        if (fresh) page = fresh;
      }
      try {
        lastResult = await this.evaluateInTarget(client, page.targetId, expression);
        paired = !!lastResult?.success && lastResult.connected !== false;
      } catch (error: any) {
        lastResult = { success: false, error: error?.message || String(error) };
      }
    }
    if (!paired) {
      throw new Error(`Extension pairing failed: ${JSON.stringify(lastResult)}`);
    }

    // Leave one clean blank tab: close the welcome/extension pages opened by
    // the installer and by this bootstrap, so tools start from a web page.
    const blankId = await this.createTarget(client, 'about:blank');
    targets = await this.listTargets(client);
    for (const target of targets) {
      if (target.type !== 'page') continue;
      if (blankId && target.targetId === blankId) continue;
      // The background browser is dedicated: close every other page (welcome,
      // popup, newtab, leftovers) so tools start from one clean blank tab.
      await this.closeTarget(client, target.targetId);
    }
    this.scheduleExtensionPageCleanup(client);
  }

  /**
   * The extension installer can open welcome.html a moment after the service
   * worker starts, i.e. after the initial cleanup. Keep closing extension pages
   * for a short window so the dedicated background instance settles on one
   * blank tab; only extension pages are touched, never real pages.
   */
  private scheduleExtensionPageCleanup(client: PipeCdpClient): void {
    const extensionPrefix = `chrome-extension://${RELEASE_EXTENSION_ID}/`;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > 6000 || this.pipe !== client) {
        clearInterval(timer);
        return;
      }
      void this.listTargets(client)
        .then(async (targets) => {
          for (const target of targets) {
            if (target.type !== 'page') continue;
            if (!target.url.startsWith(extensionPrefix)) continue;
            await this.closeTarget(client, target.targetId);
          }
        })
        .catch(() => {
          // Browser may be shutting down.
        });
    }, 500);
    timer.unref?.();
  }

  private async waitForInstance(timeoutMs: number): Promise<boolean> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (this.state !== 'starting') return false;
      if (this.hasInstance()) return true;
      await new Promise((r) => setTimeout(r, 150));
    }
    return false;
  }

  /**
   * After a mode change the old browser's WebSocket can take a moment to close;
   * otherwise `hasInstance()` reports a phantom connection and the new start is
   * skipped. Only this instance's own socket counts.
   */
  private async waitForBackgroundSocketGone(timeoutMs = 2000): Promise<void> {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (!this.hasInstance()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private startIdleTimer(): void {
    this.clearIdleTimer();
    const idleMs = resolveBackgroundIdleMs(this.currentMode, this.options);
    if (!idleMs || idleMs <= 0) return;
    this.idleTimer = setInterval(
      () => {
        if (this.state !== 'running') return;
        const last = this.lastUsedAt ?? this.startedAt ?? Date.now();
        if (Date.now() - last >= idleMs) {
          this.log(`${LOG_PREFIX} Idle for ${Math.round((Date.now() - last) / 1000)}s; stopping`);
          void this.stop('idle');
        }
      },
      Math.min(IDLE_CHECK_INTERVAL_MS, Math.max(1000, idleMs)),
    );
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (!this.idleTimer) return;
    clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  /** One-shot teardown notification for the owning manager. */
  private notifyExit(reason: string): void {
    if (this.exitNotified) return;
    this.exitNotified = true;
    try {
      this.options.onExit?.(this.instanceId, reason);
    } catch (error: any) {
      this.log(`${LOG_PREFIX} onExit handler failed: ${error?.message || error}`);
    }
  }

  /** Delete this instance's temporary profile if it qualifies. */
  private removeTemporaryProfile(): void {
    // Never delete under a live browser (including one in deferred cleanup).
    if (this.child || this.deferredChild) return;
    const dir = this.profileDir;
    if (
      !shouldRemoveBackgroundProfile({
        profileDir: dir,
        profileName: this.currentProfile,
        retainProfile: this.retainProfile || this.legacyProfileActive,
      })
    ) {
      return;
    }
    if (removeManagedTemporaryProfileDir(dir)) {
      this.profileRemoved = true;
      this.log(`${LOG_PREFIX} Removed temporary profile ${dir}`);
    }
  }

  private static waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolvePromise) => {
      let settled = false;
      const finish = (exited: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.removeListener('exit', onExit);
        child.removeListener('close', onClose);
        resolvePromise(exited);
      };
      const onExit = (): void => finish(true);
      // A spawn failure emits 'error' + 'close' without an 'exit' event.
      const onClose = (): void => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      child.once('exit', onExit);
      child.once('close', onClose);
    });
  }

  stop(reason = 'manual'): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    const hadLive = this.child !== null || this.pipe !== null;
    const wasActive = this.state === 'running' || this.state === 'starting';
    // Transition synchronously before any await so routed calls are rejected
    // while the retained-profile flag clear is still in flight.
    if (hadLive || wasActive) this.state = 'stopping';
    this.clearIdleTimer();
    // Invalidate any in-flight start() so its catch cannot clobber this stop.
    this.startGeneration += 1;
    const promise = this.performStop(reason).finally(() => {
      if (this.stopPromise === promise) this.stopPromise = null;
    });
    this.stopPromise = promise;
    return promise;
  }

  private async performStop(reason: string): Promise<void> {
    const child = this.child;
    const transient = TRANSIENT_STOP_REASONS.has(reason);
    // A retained profile outlives this process: clear its background flag while
    // the DevTools pipe is still usable, so a hand-opened profile does not keep
    // reporting background:true. The controller stays in `stopping` here, so
    // new routed calls to this instance are rejected during the flag clear.
    if (this.isProfileRetained() && (child || this.pipe)) {
      await this.clearBackgroundFlagBestEffort();
    }
    this.closePipe();
    if (child) {
      this.log(`${LOG_PREFIX} Stopping (${reason})`);
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      let exited = await BackgroundBrowser.waitForExit(child, 3000);
      if (!exited) {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        // Give SIGKILL a moment to reap the process before deleting its
        // profile; never remove the directory while the browser is alive.
        exited = await BackgroundBrowser.waitForExit(child, 1000);
      }
      this.startedAt = null;
      this.lastUsedAt = null;
      if (!exited && child.exitCode === null && child.signalCode === null) {
        // Bounded finalization expired: the process outlived the grace window.
        // Stop tracking it as live only now; defer profile cleanup to its real
        // exit and keep deleting blocked until then.
        this.log(
          `${LOG_PREFIX} Process did not exit; deferring profile cleanup ${this.profileDir}`,
        );
        if (this.child === child) this.child = null;
        this.deferredChild = child;
        this.state = 'stopped';
        child.once('exit', () => {
          if (this.deferredChild === child) this.deferredChild = null;
          void this.removeTemporaryProfileWithRetries();
          if (!transient) this.notifyExit(reason);
        });
        if (!transient) this.notifyExit(reason);
        return;
      }
    }
    if (child && this.child === child) this.child = null;
    this.state = 'stopped';
    await this.removeTemporaryProfileWithRetries();
    if (!transient) this.notifyExit(reason);
  }

  /** Wait (bounded) for the OS to report the pid gone, without blocking the loop. */
  private async waitForProcessGone(pid: number | undefined, timeoutMs: number): Promise<void> {
    if (!pid) return;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        return; // ESRCH: process is gone
      }
      await delay(10);
    }
  }

  /**
   * Remove the temporary profile, retrying while it re-appears: a browser that
   * was killed can recreate its profile directories for a brief moment, which
   * would otherwise leave an empty instance directory behind on shutdown.
   */
  private async removeTemporaryProfileWithRetries(attempts = 4): Promise<void> {
    // Retained/named/legacy profiles are never removed: return before any
    // existence polling or sleep, so shutdown does not waste time on them.
    if (
      !shouldRemoveBackgroundProfile({
        profileDir: this.profileDir,
        profileName: this.currentProfile,
        retainProfile: this.retainProfile || this.legacyProfileActive,
      })
    ) {
      return;
    }
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      this.removeTemporaryProfile();
      const dir = this.profileDir;
      if (!dir || !existsSync(dir)) return;
      if (attempt < attempts - 1) {
        await delay(50);
      }
    }
  }

  /**
   * Phase 1 of disposal: synchronously stop observing, kill the process, and
   * hand the pid back so a manager can wait for every instance with one shared
   * deadline. Does no waiting or profile removal (see finishDispose).
   */
  beginDispose(): { pid?: number } {
    this.clearIdleTimer();
    // Invalidate any in-flight start() so its catch cannot touch a replacement.
    this.startGeneration += 1;
    const child = this.child;
    this.disposingChild = child;
    this.child = null;
    this.closePipe();
    if (child) {
      this.state = 'stopping';
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    } else {
      this.state = 'stopped';
    }
    return { pid: child?.pid ?? undefined };
  }

  /**
   * Phase 2 of disposal: wait (bounded, without blocking the event loop) for
   * this controller's own process, then remove its temporary profile. If the
   * process is still alive after the bound, defer cleanup to its real exit,
   * exactly like stop().
   */
  async finishDispose(): Promise<void> {
    const child = this.disposingChild;
    this.disposingChild = null;
    this.state = 'stopped';
    if (child) {
      // Short final check: the manager already waited for every pid with one
      // shared deadline, so never re-introduce a per-instance long block here.
      await this.waitForProcessGone(child.pid, 100);
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        this.deferredChild = child;
        child.once('exit', () => {
          if (this.deferredChild === child) this.deferredChild = null;
          void this.removeTemporaryProfileWithRetries();
          this.notifyExit('shutdown');
        });
        this.notifyExit('shutdown');
        return;
      }
    }
    await this.removeTemporaryProfileWithRetries();
    this.notifyExit('shutdown');
  }

  dispose(): void {
    this.beginDispose();
    void this.finishDispose();
  }
}
