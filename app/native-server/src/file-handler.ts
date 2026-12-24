import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import * as dns from 'dns';
import * as https from 'https';
import { isIP } from 'net';

/**
 * File handler for managing file uploads through the native messaging host.
 *
 * Security model:
 * - Writes are confined to `rootDir`; every download/base64 save gets its own
 *   `mkdtemp` directory (mode 0700) and the file itself is created 0600.
 * - A caller-supplied `fileName` is reduced to a basename, traversal/absolute
 *   paths and NUL bytes are rejected, and the final path is resolved and
 *   checked against the per-request directory.
 * - Reads (verifyFile / readBase64File / analyzeTrace) are confined to an
 *   explicit allowlist: the uploads root plus any directories listed in
 *   CHROME_MCP_UPLOAD_DIRS. /proc, /sys and /dev are always denied, and
 *   symlinks are canonicalized with realpath before the check.
 * - Downloads require https, resolve DNS with a private/reserved-address guard
 *   at connection time, cap redirects and total bytes (basic SSRF defence).
 */

export const UPLOADS_ROOT_NAME = 'chrome-mcp-uploads';
export const READ_ALLOWLIST_ENV = 'CHROME_MCP_UPLOAD_DIRS';
/** Only the current user may traverse the uploads root. */
export const UPLOADS_ROOT_MODE = 0o700;

const DEFAULT_MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const UPLOAD_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const DANGEROUS_READ_ROOTS = ['/proc', '/sys', '/dev'];

export interface FileHandlerOptions {
  /** Root for generated uploads. Defaults to <tmp>/chrome-mcp-uploads. */
  rootDir?: string;
  /** Extra directories allowed for reads (in addition to the root). */
  allowedReadDirs?: string[];
  /** Maximum bytes accepted from a download. */
  maxDownloadBytes?: number;
  /** Maximum bytes accepted from an upload / staged base64 file. */
  maxUploadBytes?: number;
  /** Maximum redirect hops followed by a download. */
  maxRedirects?: number;
  /** Injectable HTTPS transport for tests (defaults to native node:https). */
  requestImpl?: DownloadRequest;
}

type LookupAll = (
  hostname: string,
  options: { all: true; verbatim: boolean },
) => Promise<Array<{ address: string; family: number }>>;

/** Minimal response surface used by the download path. */
export interface DownloadResponse {
  status: number;
  statusText: string;
  headers: { get(name: string): string | null };
  body: (AsyncIterable<Buffer> & { destroy?: () => void }) | null;
}

export type DownloadRequest = (
  url: URL,
  options: {
    agent: https.Agent;
    timeoutMs: number;
    headers: Record<string, string>;
  },
) => Promise<DownloadResponse>;

/**
 * Expand an IPv6 literal into its eight 16-bit groups, or null when it is not
 * a well-formed address. Handles `::` compression and a trailing embedded
 * dotted-quad IPv4 (`::ffff:192.168.0.1`).
 */
export function parseIpv6Groups(rawAddress: string): number[] | null {
  let text = String(rawAddress).trim().toLowerCase();
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  if (!text.includes(':')) return null;

  // Fold a trailing dotted-quad into two hex groups.
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const parts = tail.split('.').map((part) => Number.parseInt(part, 10));
    if (
      parts.length !== 4 ||
      parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
    ) {
      return null;
    }
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;

  const parseGroups = (value: string): string[] => (value === '' ? [] : value.split(':'));
  const head = parseGroups(halves[0]);
  const rest = halves.length === 2 ? parseGroups(halves[1]) : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - rest.length;
    if (missing < 1) return null; // `::` must stand for at least one zero group
    groups = [...head, ...Array<string>(missing).fill('0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;

  const nums: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    nums.push(Number.parseInt(group, 16));
  }
  return nums;
}

/**
 * True when an address is loopback, private, link-local, CGNAT, multicast,
 * reserved, or cloud metadata space. Hostnames are not addresses and return
 * false (they are checked after DNS resolution).
 */
export function isPrivateOrReservedAddress(rawAddress: string): boolean {
  if (typeof rawAddress !== 'string') return true;
  let host = rawAddress.trim();
  if (!host) return true;
  // Strip an IPv6 zone index and optional brackets.
  host = host.split('%')[0];
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);

  // IPv4-mapped IPv6: ::ffff:127.0.0.1 or ::ffff:7f00:1. The translated form
  // `::ffff:0:a.b.c.d` also starts with `::ffff:`; if the tail is not a plain
  // IPv4/hex pair, fall through to the parsed IPv6 checks below.
  const mapped = /^::ffff:(.+)$/i.exec(host);
  if (mapped) {
    const inner = mapped[1];
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(inner)) {
      return isPrivateOrReservedAddress(inner);
    }
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(inner);
    if (hex) {
      const hi = Number.parseInt(hex[1], 16);
      const lo = Number.parseInt(hex[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedAddress(ipv4);
    }
    if (!inner.includes(':')) return true;
  }

  const family = isIP(host);

  if (family === 4) {
    const parts = host.split('.').map((part) => Number.parseInt(part, 10));
    if (parts.length !== 4 || parts.some((part) => !Number.isFinite(part))) return true;
    const [a, b, c] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // loopback
    if (a === 169 && b === 254) return true; // link-local + 169.254.169.254 metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / cloud metadata
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0/24, 192.0.2/24
    if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast + reserved + broadcast
    return false;
  }

  if (family === 6) {
    const lower = host.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // fc00::/7 unique local
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // fe80::/10 link-local
    if (/^ff[0-9a-f]{2}:/.test(lower)) return true; // ff00::/8 multicast
    if (/^2001:db8:/.test(lower)) return true; // documentation range

    const groups = parseIpv6Groups(lower);
    if (!groups) {
      // isIP() accepted it but we cannot classify it: fail closed.
      return true;
    }
    const [g0, g1, g2, g3, g4, g5] = groups;
    const isZero = (value: number) => value === 0;

    // Same families as the string checks above, expressed on the parsed groups
    // so compressed and expanded spellings behave identically.
    if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8
    if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32

    // IPv4-compatible `::a.b.c.d` (::/96, excluding :: and ::1 handled above).
    if ([g0, g1, g2, g3, g4, g5].every(isZero)) return true;

    // IPv4-translated `::ffff:0:a.b.c.d` (::ffff:0:0/96).
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
      return true;
    }

    // NAT64: well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48. These embed
    // an IPv4 destination in the low 32 bits, so a private target is reachable
    // through an address that does not look private at the IPv6 level.
    if (
      g0 === 0x0064 &&
      g1 === 0xff9b &&
      (g2 === 1 || (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0))
    ) {
      return true;
    }

    // 6to4 (2002::/16) embeds the IPv4 relay/endpoint in groups 1-2.
    if (g0 === 0x2002) return true;

    // Teredo (2001::/32) obfuscates an IPv4 client address in the low 32 bits.
    if (g0 === 0x2001 && g1 === 0x0000) return true;

    return false;
  }

  return false;
}

/** True when `candidate` resolves to `root` itself or somewhere below it. */
export function isPathInside(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  if (resolvedCandidate === resolvedRoot) return true;
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  return resolvedCandidate.startsWith(prefix);
}

/**
 * Reduce a caller-supplied filename to a safe basename.
 *
 * Rejects empty values, NUL bytes, absolute paths and any `..` segment. Other
 * separators are collapsed to their final segment (path.basename semantics).
 */
export function sanitizeFileName(raw: unknown, fallback: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string') throw new Error('fileName must be a string');
  if (raw.includes('\0')) throw new Error('fileName must not contain NUL bytes');
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('fileName must not be empty');
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    throw new Error('fileName must not be an absolute path');
  }
  const segments = trimmed.split(/[\\/]+/);
  if (segments.some((segment) => segment === '..')) {
    throw new Error('fileName must not contain path traversal');
  }
  const base = path.basename(segments[segments.length - 1]);
  if (!base || base === '.' || base === '..') throw new Error('Invalid fileName');
  return base;
}

function expandUserDir(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function canonicalizeDir(dir: string): string {
  const resolved = path.resolve(dir);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error: any) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Create/validate the uploads root.
 *
 * A pre-created symlink at this path would otherwise redirect every read and
 * write to an attacker-chosen directory while still appearing to be "the
 * uploads root" after realpath canonicalization. Therefore:
 *   - the root itself must be a real directory (lstat, never a symlink);
 *   - it must be owned by the current user (POSIX);
 *   - it must have mode 0700 (enforced with chmod, then verified).
 *
 * Returns the canonical (realpath) root so callers can compare read targets
 * against the directory that was actually validated.
 */
function assertSafeRootDirectory(rootDir: string): string {
  let stats = lstatOrNull(rootDir);
  if (!stats) {
    try {
      fs.mkdirSync(rootDir, { recursive: true, mode: UPLOADS_ROOT_MODE });
    } catch (error) {
      throw new Error(`Cannot create uploads directory ${rootDir}: ${errorMessage(error)}`);
    }
    stats = fs.lstatSync(rootDir);
  }

  if (stats.isSymbolicLink()) {
    throw new Error(`Uploads root must not be a symbolic link: ${rootDir}`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`Uploads root is not a directory: ${rootDir}`);
  }

  // Ownership is only meaningful where uid/gid exist (POSIX).
  if (typeof process.getuid === 'function') {
    const uid = process.getuid();
    if (typeof stats.uid === 'number' && stats.uid !== uid) {
      throw new Error(
        `Uploads root must be owned by the current user (uid ${uid}); ` +
          `found uid ${stats.uid}: ${rootDir}`,
      );
    }
  }

  try {
    fs.chmodSync(rootDir, UPLOADS_ROOT_MODE);
  } catch {
    // chmod is a no-op / unsupported on some platforms (e.g. Windows).
  }
  if (process.platform !== 'win32') {
    const mode = fs.lstatSync(rootDir).mode & 0o777;
    if (mode !== UPLOADS_ROOT_MODE) {
      throw new Error(
        `Uploads root must have mode 0700 (found ${mode.toString(8).padStart(3, '0')}): ${rootDir}`,
      );
    }
  }

  // realpath after the symlink check: the final component is known to be a
  // real directory. Parent components may legitimately be symlinks on some
  // platforms (e.g. /tmp -> /private/tmp), which realpath folds in.
  return fs.realpathSync(rootDir);
}

const defaultLookup: LookupAll = (hostname, options) =>
  dns.promises.lookup(hostname, options) as Promise<Array<{ address: string; family: number }>>;

/**
 * Validate a download URL before any connection is made: https only, no
 * embedded credentials, and no private/reserved literal address or `localhost`
 * hostname. Hostnames are resolved here for a clear early error; the actual
 * connection additionally re-validates every resolved address (see
 * createGuardedAgent), which also covers DNS rebinding.
 */
export async function assertSafeDownloadUrl(
  rawUrl: string,
  lookup: LookupAll = defaultLookup,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new Error('Invalid download URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error('Only https:// download URLs are allowed');
  }
  if (url.username || url.password) {
    throw new Error('Download URL must not include credentials');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!hostname) throw new Error('Download URL must include a host');
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    throw new Error('Download URL host is not allowed');
  }
  if (isIP(hostname)) {
    if (isPrivateOrReservedAddress(hostname)) {
      throw new Error(`Download URL targets a private/reserved address: ${hostname}`);
    }
    return url;
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(
      `Cannot resolve download host ${hostname}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new Error(`Cannot resolve download host: ${hostname}`);
  }
  for (const entry of addresses) {
    if (isPrivateOrReservedAddress(entry.address)) {
      throw new Error(
        `Download URL resolves to a private/reserved address (${entry.address}): ${hostname}`,
      );
    }
  }
  return url;
}

export type GuardedLookup = (
  hostname: string,
  options: Record<string, unknown>,
  callback: (error: Error | null, addresses: Array<{ address: string; family: number }>) => void,
) => void;

/**
 * Connection-time DNS guard: rejects any resolved private/reserved address.
 *
 * Node's `autoSelectFamily` asks the lookup callback for all addresses
 * (`options.all === true`) and expects an array back. Returning a single
 * `(address, family)` pair in that case makes net.connect fail with
 * ERR_INVALID_IP_ADDRESS before any connection (and flips to a string when the
 * caller wants one address).
 */
export function createGuardedAgent(
  lookupImpl: GuardedLookup = dns.lookup as unknown as GuardedLookup,
): https.Agent {
  return new https.Agent({
    lookup: ((hostname: string, options: any, callback: any) => {
      lookupImpl(hostname, { ...options, all: true, verbatim: true }, (error, addresses) => {
        if (error) {
          callback(error, '', 0);
          return;
        }
        const list = Array.isArray(addresses) ? addresses : [];
        if (list.length === 0) {
          callback(new Error(`No addresses for ${hostname}`), '', 0);
          return;
        }
        for (const entry of list) {
          if (isPrivateOrReservedAddress(entry.address)) {
            callback(
              new Error(`Blocked private/reserved address ${entry.address} for ${hostname}`),
              '',
              0,
            );
            return;
          }
        }
        if (options?.all === true) {
          callback(null, list);
          return;
        }
        const first = list[0];
        callback(null, first.address, first.family);
      });
    }) as any,
  });
}

/**
 * Perform one GET over native `node:https`.
 *
 * The guarded agent supplied by the caller resolves DNS with the
 * private/reserved-address check at connection time, so the SSRF protection is
 * identical to the previous fetch-based path. Redirects are never followed
 * here (`redirect: manual` semantics): the caller inspects the status/location
 * and revalidates the next URL.
 */
export const nodeHttpsRequest: DownloadRequest = (url, options) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const request = https.request(
      url,
      {
        method: 'GET',
        agent: options.agent,
        headers: options.headers,
        timeout: options.timeoutMs,
      },
      (response) => {
        settled = true;
        const headers = {
          get(name: string): string | null {
            const value = response.headers[name.toLowerCase()];
            if (Array.isArray(value)) return value.join(', ');
            return value ?? null;
          },
        };
        resolve({
          status: response.statusCode ?? 0,
          statusText: response.statusMessage ?? '',
          headers,
          body: response,
        });
      },
    );

    // Socket idle timeout. `timeout` alone does not abort; destroy the request
    // so a stalled connect or body read fails instead of hanging.
    request.once('timeout', () => {
      request.destroy(new Error(`network timeout at: ${url.toString()}`));
    });
    request.once('error', (error) => {
      if (!settled) reject(error);
    });
    request.end();
  });

/** Drop a response body we are not going to read (redirects / HTTP errors). */
function discardResponseBody(response: DownloadResponse): void {
  const stream = response.body;
  if (!stream) return;
  try {
    // Swallow a late socket error so destroying an unread body cannot surface
    // as an unhandled 'error' event.
    (stream as any).on?.('error', () => {});
    stream.destroy?.();
  } catch {
    // ignore
  }
}

/** Read a response body while enforcing a hard byte cap. */
async function readCappedBody(response: DownloadResponse, maxBytes: number): Promise<Buffer> {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader) {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Download exceeds the ${maxBytes} byte limit`);
    }
  }
  const stream = response.body;
  if (!stream) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      try {
        stream.destroy?.();
      } catch {
        // ignore
      }
      throw new Error(`Download exceeds the ${maxBytes} byte limit`);
    }
    chunks.push(buffer);
  }
  // A destroyed/aborted response can end the iterator without 'end'. Never
  // persist a truncated body as if the download succeeded.
  if ((stream as any).complete === false) {
    throw new Error('Download response body was interrupted before completion');
  }
  return Buffer.concat(chunks);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parse an optional read byte cap; rejects non-positive/invalid values. */
function normalizeReadByteLimit(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const limit = Number(value);
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error('maxBytes must be a positive number');
  }
  return Math.floor(limit);
}

export class FileHandler {
  private readonly rootDir: string;
  /** Canonical path of the validated uploads root (never a symlink). */
  private rootRealPath = '';
  private readonly allowedReadRoots: string[];
  private readonly maxDownloadBytes: number;
  private readonly maxUploadBytes: number;
  private readonly maxRedirects: number;
  private readonly requestImpl: DownloadRequest;
  private lastCleanupAt = 0;

  constructor(options: FileHandlerOptions = {}) {
    this.rootDir = path.resolve(
      options.rootDir?.trim() || path.join(os.tmpdir(), UPLOADS_ROOT_NAME),
    );
    this.maxDownloadBytes = options.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
    this.maxUploadBytes =
      options.maxUploadBytes ?? options.maxDownloadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    this.maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
    this.requestImpl = options.requestImpl ?? nodeHttpsRequest;

    // Validate/create the root before it can be trusted as an allowlist entry.
    this.rootRealPath = this.ensureRootDir();

    const extraDirs = (options.allowedReadDirs ?? [])
      .map(expandUserDir)
      .filter((dir): dir is string => dir.length > 0);
    const envDirs = (process.env[READ_ALLOWLIST_ENV] ?? '')
      .split(path.delimiter)
      .map(expandUserDir)
      .filter((dir): dir is string => dir.length > 0);
    this.allowedReadRoots = Array.from(
      new Set([this.rootRealPath, ...extraDirs, ...envDirs].map(canonicalizeDir)),
    );
  }

  /**
   * Revalidate the root and return its canonical path. Called on construction
   * and before every write/read so a root swapped for a symlink after startup
   * is rejected instead of silently trusted.
   */
  private ensureRootDir(): string {
    const realPath = assertSafeRootDirectory(this.rootDir);
    if (this.rootRealPath && realPath !== this.rootRealPath) {
      throw new Error(`Uploads root changed unexpectedly (expected ${this.rootRealPath})`);
    }
    return realPath;
  }

  private createRequestDir(): string {
    this.ensureRootDir();
    const dir = fs.mkdtempSync(path.join(this.rootDir, 'req-'));
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore
    }
    return dir;
  }

  /**
   * Handle file preparation request from the extension
   */
  async handleFileRequest(request: any): Promise<any> {
    const payload = request && typeof request === 'object' ? request : {};
    const {
      action,
      fileUrl,
      base64Data,
      fileName,
      filePath,
      traceFilePath,
      insightName,
      maxBytes,
    } = payload;

    try {
      switch (action) {
        case 'prepareFile':
          if (fileUrl) {
            return await this.downloadFile(String(fileUrl), fileName);
          } else if (base64Data) {
            return await this.saveBase64File(String(base64Data), fileName);
          } else if (filePath) {
            return await this.verifyFile(String(filePath));
          }
          break;

        case 'readBase64File': {
          if (!filePath) return { success: false, error: 'filePath is required' };
          return await this.readBase64File(String(filePath), maxBytes);
        }

        case 'cleanupFile':
          return await this.cleanupFile(filePath);

        case 'analyzeTrace': {
          const targetPath = traceFilePath || filePath;
          if (!targetPath) {
            return { success: false, error: 'traceFilePath is required' };
          }
          try {
            // Trace files are also read from disk, so apply the same allowlist.
            const { realPath } = this.resolveReadablePath(targetPath);
            // With tsconfig moduleResolution=NodeNext, relative ESM imports need explicit .js extension
            const { analyzeTraceFile } = await import('./trace-analyzer.js');
            const res = await analyzeTraceFile(realPath, insightName);
            return { success: true, ...res };
          } catch (e: any) {
            return { success: false, error: e?.message || String(e) };
          }
        }

        default:
          return {
            success: false,
            error: `Unknown file action: ${action}`,
          };
      }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Download a file from an https URL and save it to a per-request temp dir.
   */
  private async downloadFile(fileUrl: string, fileName?: string): Promise<any> {
    try {
      let current = await assertSafeDownloadUrl(fileUrl);
      const agent = createGuardedAgent();

      for (let hop = 0; hop <= this.maxRedirects; hop++) {
        const response = await this.requestImpl(current, {
          agent,
          timeoutMs: DOWNLOAD_TIMEOUT_MS,
          headers: {
            accept: '*/*',
            // Ask for identity so the byte cap applies to the bytes we store.
            'accept-encoding': 'identity',
            'user-agent': 'chromabridge-bridge',
          },
        });

        if (REDIRECT_STATUS.has(response.status)) {
          const location = response.headers.get('location');
          discardResponseBody(response);
          if (!location) {
            throw new Error(`Redirect ${response.status} did not include a Location header`);
          }
          if (hop === this.maxRedirects) {
            throw new Error('Too many redirects while downloading file');
          }
          current = await assertSafeDownloadUrl(new URL(location, current).toString());
          continue;
        }

        if (response.status < 200 || response.status >= 300) {
          discardResponseBody(response);
          throw new Error(
            `Failed to download file: HTTP ${response.status} ${response.statusText}`,
          );
        }

        const buffer = await readCappedBody(response, this.maxDownloadBytes);
        const finalFileName = sanitizeFileName(fileName, this.generateFileName(fileUrl));
        return this.writeTempFile(buffer, finalFileName);
      }
      throw new Error('Too many redirects while downloading file');
    } catch (error) {
      throw new Error(`Failed to download file from URL: ${errorMessage(error)}`);
    }
  }

  /**
   * Save base64 data as a file in a per-request temp dir.
   */
  private async saveBase64File(base64Data: string, fileName?: string): Promise<any> {
    try {
      // Remove data URL prefix if present
      const base64Content = base64Data.replace(/^data:.*?;base64,/, '');
      // Reject oversized payloads before allocating the decoded buffer.
      if (base64Content.length > Math.ceil((this.maxUploadBytes * 4) / 3) + 1024) {
        throw new Error(`Upload exceeds the ${this.maxUploadBytes} byte limit`);
      }
      const buffer = Buffer.from(base64Content, 'base64');
      if (buffer.length > this.maxUploadBytes) {
        throw new Error(`Upload exceeds the ${this.maxUploadBytes} byte limit`);
      }
      const finalFileName = sanitizeFileName(fileName, `upload-${Date.now()}.bin`);
      return this.writeTempFile(buffer, finalFileName);
    } catch (error) {
      throw new Error(`Failed to save base64 file: ${errorMessage(error)}`);
    }
  }

  /** Write a buffer to a fresh 0700 request dir with a 0600 file. */
  private writeTempFile(buffer: Buffer, fileName: string): any {
    this.maybeCleanupOldFiles();
    const requestDir = this.createRequestDir();
    const target = path.resolve(requestDir, fileName);
    const prefix = path.resolve(requestDir) + path.sep;
    if (!target.startsWith(prefix)) {
      throw new Error('Refusing to write outside the uploads directory');
    }
    fs.writeFileSync(target, buffer, { mode: 0o600 });
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      // ignore
    }
    return {
      success: true,
      filePath: target,
      fileName,
      size: buffer.length,
    };
  }

  /**
   * Canonicalize a read target and enforce the allowlist and dangerous-root
   * denials. Throws with an actionable message on any violation.
   */
  private resolveReadablePath(rawPath: unknown): { realPath: string; stats: fs.Stats } {
    if (typeof rawPath !== 'string' || !rawPath.trim()) {
      throw new Error('filePath is required');
    }
    if (rawPath.includes('\0')) {
      throw new Error('filePath must not contain NUL bytes');
    }

    // The root may have been replaced since startup; revalidate it before it is
    // used as a trust boundary (throws if it became a symlink or changed).
    this.ensureRootDir();

    const resolved = path.resolve(rawPath);
    if (DANGEROUS_READ_ROOTS.some((root) => isPathInside(root, resolved))) {
      throw new Error(`Reading from system paths is not allowed: ${rawPath}`);
    }

    // Canonicalize the whole path. A symlinked root, or a symlink component
    // anywhere below it that escapes the allowlist, resolves outside the real
    // root and is rejected by the containment check below.
    let realPath: string;
    try {
      realPath = fs.realpathSync(resolved);
    } catch {
      throw new Error(`File does not exist: ${rawPath}`);
    }
    if (DANGEROUS_READ_ROOTS.some((root) => isPathInside(root, realPath))) {
      throw new Error(`Reading from system paths is not allowed: ${rawPath}`);
    }
    if (!this.allowedReadRoots.some((root) => isPathInside(root, realPath))) {
      throw new Error(
        `File is outside the allowed upload directories: ${rawPath}. ` +
          `Stage it under the uploads directory or set ${READ_ALLOWLIST_ENV} to an explicit directory.`,
      );
    }

    const stats = fs.statSync(realPath);
    if (!stats.isFile()) {
      throw new Error(`Path is not a file: ${rawPath}`);
    }
    return { realPath, stats };
  }

  /**
   * Verify that a file exists, is a regular file, and is inside an allowed dir.
   */
  private async verifyFile(filePath: string): Promise<any> {
    try {
      const { realPath, stats } = this.resolveReadablePath(filePath);
      fs.accessSync(realPath, fs.constants.R_OK);
      return {
        success: true,
        filePath: realPath,
        fileName: path.basename(realPath),
        size: stats.size,
      };
    } catch (error) {
      throw new Error(`Failed to verify file: ${errorMessage(error)}`);
    }
  }

  /**
   * Read file content and return as base64 string (allowlisted paths only).
   *
   * `maxBytes` is checked against the on-disk size before any read/allocation,
   * so an oversized file can never be fully read or base64-encoded just to be
   * rejected afterwards. Reads are also capped to the size observed at stat
   * time, so a file that grows mid-read cannot exceed the validated size.
   */
  private async readBase64File(filePath: string, maxBytes?: unknown): Promise<any> {
    try {
      const { realPath, stats } = this.resolveReadablePath(filePath);
      const limit = normalizeReadByteLimit(maxBytes);
      if (limit !== undefined && stats.size > limit) {
        throw new Error(`File is ${stats.size} bytes, over the ${limit} byte read limit`);
      }
      const readSize = limit === undefined ? stats.size : Math.min(stats.size, limit);
      const buffer = Buffer.alloc(readSize);
      let read = 0;
      const fd = fs.openSync(realPath, 'r');
      try {
        while (read < readSize) {
          const chunk = fs.readSync(fd, buffer, read, readSize - read, read);
          if (chunk <= 0) break;
          read += chunk;
        }
      } finally {
        fs.closeSync(fd);
      }
      const buf = read === readSize ? buffer : buffer.subarray(0, read);
      return {
        success: true,
        filePath: realPath,
        fileName: path.basename(realPath),
        size: stats.size,
        base64Data: buf.toString('base64'),
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to read file: ${errorMessage(error)}`,
      };
    }
  }

  /**
   * Clean up a temporary file. Only paths inside the uploads root (compared
   * with a trailing separator, so siblings like `chrome-mcp-uploads-evil` are
   * rejected) are eligible.
   */
  private async cleanupFile(filePath: unknown): Promise<any> {
    try {
      if (typeof filePath !== 'string' || !filePath.trim()) {
        return { success: false, error: 'filePath is required' };
      }
      if (filePath.includes('\0')) {
        return { success: false, error: 'filePath must not contain NUL bytes' };
      }

      const root = this.ensureRootDir();
      const lexicalRoot = path.resolve(this.rootDir);
      const resolved = path.resolve(filePath);
      if (resolved === lexicalRoot || !isPathInside(lexicalRoot, resolved)) {
        return {
          success: false,
          error: 'Can only cleanup files in temp directory',
        };
      }

      // Resolve symlinks before deleting so a link cannot point outside the root.
      let target = resolved;
      try {
        target = fs.realpathSync(resolved);
      } catch {
        // Missing file: treat as already removed below.
      }
      if (target === root || !isPathInside(root, target)) {
        return {
          success: false,
          error: 'Can only cleanup files in temp directory',
        };
      }

      let stats: fs.Stats;
      try {
        stats = fs.lstatSync(resolved);
      } catch {
        return { success: true, message: 'File already removed' };
      }
      if (stats.isDirectory()) {
        return { success: false, error: 'Can only cleanup files, not directories' };
      }

      fs.unlinkSync(resolved);
      // Remove the now-empty per-request directory, if any. Never remove the
      // uploads root itself (legacy files may live directly in it).
      const parent = path.dirname(resolved);
      if (parent !== lexicalRoot) {
        try {
          fs.rmdirSync(parent);
        } catch {
          // Not empty or already gone.
        }
      }

      return {
        success: true,
        message: 'File cleaned up successfully',
      };
    } catch (error) {
      return {
        success: false,
        error: `Failed to cleanup file: ${errorMessage(error)}`,
      };
    }
  }

  /**
   * Generate a filename from URL or create a unique one
   */
  private generateFileName(url?: string): string {
    if (url) {
      try {
        const urlObj = new URL(url);
        const pathname = urlObj.pathname;
        const basename = path.basename(pathname);
        if (basename && basename !== '/') {
          // Add random suffix to avoid collisions
          const ext = path.extname(basename);
          const name = path.basename(basename, ext);
          const randomSuffix = crypto.randomBytes(4).toString('hex');
          return `${name}-${randomSuffix}${ext}`;
        }
      } catch {
        // Invalid URL, fall through to generate random name
      }
    }

    // Generate random filename
    return `upload-${crypto.randomBytes(8).toString('hex')}.bin`;
  }

  /** Run cleanup at most once per interval from the write hot path. */
  private maybeCleanupOldFiles(): void {
    const now = Date.now();
    if (now - this.lastCleanupAt < UPLOAD_CLEANUP_INTERVAL_MS) return;
    this.lastCleanupAt = now;
    this.cleanupOldFiles();
  }

  /**
   * Clean up old temporary files and per-request directories (older than 1h).
   */
  cleanupOldFiles(): void {
    this.lastCleanupAt = Date.now();
    try {
      const root = this.ensureRootDir();
      const now = Date.now();
      const oneHour = 60 * 60 * 1000;

      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        const filePath = path.join(root, entry.name);
        try {
          const stats = fs.lstatSync(filePath);
          if (now - stats.mtimeMs <= oneHour) continue;
          if (stats.isDirectory()) {
            fs.rmSync(filePath, { recursive: true, force: true });
          } else {
            fs.unlinkSync(filePath);
          }
          // Use stderr to avoid polluting stdout (Native Messaging protocol)
          console.error(`Cleaned up old temp file: ${entry.name}`);
        } catch {
          // A concurrent cleanup may have removed it already.
        }
      }
    } catch (error) {
      console.error('Error cleaning up old files:', error);
    }
  }
}

export default new FileHandler();
