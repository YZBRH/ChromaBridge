/**
 * Local environment diagnostics for the standalone bridge (`doctor` command).
 *
 * Detects Chrome / Chromium / Edge executables on the current machine and
 * reports their versions. Branded Chrome and Edge builds may ignore
 * `--load-extension` when launched by the bridge, so the report explains how to
 * install Chrome for Testing and point `CHROME_MCP_BROWSER_PATH` at it.
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, realpathSync } from 'node:fs';
import { buildBackgroundBrowserEnv, knownBrowserExecutablePaths } from '../background-browser';
import { generateNonce, verifyHubProof } from '../bridge-auth';

export type BrowserBrand = 'chrome-for-testing' | 'chromium' | 'chrome' | 'edge' | 'unknown';
export type BrowserSource = 'env' | 'known' | 'path';

export interface BrowserCandidate {
  path: string;
  source: BrowserSource;
}

export interface BrowserInfo extends BrowserCandidate {
  brand: BrowserBrand;
  branded: boolean;
  version: string | null;
}

export type ExtensionProbeStatus =
  'online' | 'offline' | 'auth_error' | 'hub_unreachable' | 'timeout' | 'error' | 'skipped';

export interface ExtensionProbeResult {
  status: ExtensionProbeStatus;
  detail: string;
}

export interface DoctorReport {
  platform: NodeJS.Platform;
  nodeVersion: string;
  browsers: BrowserInfo[];
  selected: BrowserInfo | null;
  warnings: string[];
  recommendations: string[];
  extension?: ExtensionProbeResult;
}

export interface DoctorDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  exists?: (filePath: string) => boolean;
  isExecutable?: (filePath: string) => boolean;
  realpath?: (filePath: string) => string;
  readVersion?: (filePath: string) => string | null;
  nodeVersion?: string;
}

const MIN_CHROME_MAJOR = 116;
const CHROME_FOR_TESTING_COMMAND =
  'npx -y @puppeteer/browsers install chrome@stable --path ./chrome-for-testing';

function realpathDefault(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function isExecutableDefault(filePath: string): boolean {
  try {
    accessSync(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function readBrowserVersion(
  filePath: string,
  deps: { spawnSync?: typeof spawnSync; env?: NodeJS.ProcessEnv } = {},
): string | null {
  try {
    const spawnFn = deps.spawnSync ?? spawnSync;
    // Never hand CHROME_MCP_* (including the pairing token) to a browser probe.
    const env = buildBackgroundBrowserEnv(deps.env ?? process.env);
    const result = spawnFn(filePath, ['--version'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      env,
    });
    if (result.error) return null;
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const match = output.match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function parseVersionOutput(output: string | null | undefined): string | null {
  if (!output) return null;
  const match = String(output).match(/(\d+\.\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : null;
}

export function classifyBrowser(filePath: string, versionText = ''): BrowserBrand {
  const label = `${filePath} ${versionText}`.toLowerCase();
  if (label.includes('chrome for testing') || label.includes('chrome-for-testing')) {
    return 'chrome-for-testing';
  }
  if (label.includes('chromium')) return 'chromium';
  if (
    label.includes('msedge') ||
    label.includes('microsoft edge') ||
    label.includes('microsoft-edge') ||
    label.includes('edge.app')
  ) {
    return 'edge';
  }
  if (
    label.includes('google chrome') ||
    label.includes('google-chrome') ||
    label.includes('chrome.exe') ||
    /(^|\/)chrome$/.test(label)
  ) {
    return 'chrome';
  }
  return 'unknown';
}

export function isBrandedBrowser(brand: BrowserBrand): boolean {
  return brand === 'chrome' || brand === 'edge';
}

export function candidateBrowserPaths(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): BrowserCandidate[] {
  const list: BrowserCandidate[] = [];
  const envPath = env.CHROME_MCP_BROWSER_PATH?.trim();
  if (envPath) list.push({ path: envPath, source: 'env' });

  for (const path of knownBrowserExecutablePaths(platform, env)) {
    list.push({ path, source: 'known' });
  }

  const pathNames =
    platform === 'win32'
      ? ['chrome.exe', 'chromium.exe', 'msedge.exe']
      : [
          'chromium',
          'chromium-browser',
          'google-chrome-stable',
          'google-chrome',
          'chrome',
          'microsoft-edge',
        ];
  const pathValue = env.PATH || '';
  const separator = platform === 'win32' ? ';' : ':';
  for (const dir of pathValue.split(separator)) {
    if (!dir) continue;
    for (const name of pathNames) {
      const join = platform === 'win32' ? '\\' : '/';
      const candidate = dir.endsWith(join) ? `${dir}${name}` : `${dir}${join}${name}`;
      list.push({ path: candidate, source: 'path' });
    }
  }
  return list;
}

export function createDoctorReport(deps: DoctorDeps = {}): DoctorReport {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const isExecutable = deps.isExecutable ?? isExecutableDefault;
  const realpath = deps.realpath ?? realpathDefault;
  const readVersion = deps.readVersion ?? readBrowserVersion;
  const nodeVersion = deps.nodeVersion ?? process.version;

  const warnings: string[] = [];
  const recommendations: string[] = [];
  const browsers: BrowserInfo[] = [];
  const seen = new Set<string>();
  const seenCanonical = new Set<string>();

  const envPath = env.CHROME_MCP_BROWSER_PATH?.trim();
  if (envPath && !exists(envPath)) {
    warnings.push(`CHROME_MCP_BROWSER_PATH points to a missing file: ${envPath}`);
  }

  for (const candidate of candidateBrowserPaths(platform, env)) {
    if (seen.has(candidate.path)) continue;
    seen.add(candidate.path);
    if (!exists(candidate.path)) continue;
    let canonical = candidate.path;
    try {
      canonical = realpath(candidate.path) || candidate.path;
    } catch {
      canonical = candidate.path;
    }
    // Skip duplicate candidates that point at the same file (e.g. merged /bin -> /usr/bin).
    if (seenCanonical.has(canonical)) continue;
    seenCanonical.add(canonical);
    if (!isExecutable(candidate.path)) {
      if (candidate.source === 'env') {
        warnings.push(`CHROME_MCP_BROWSER_PATH is not executable: ${candidate.path}`);
      } else if (candidate.source === 'known') {
        warnings.push(`Browser candidate is not executable: ${candidate.path}`);
      }
      continue;
    }
    const versionText = readVersion(candidate.path) ?? '';
    const version = parseVersionOutput(versionText);
    const brand = classifyBrowser(candidate.path, versionText);
    browsers.push({
      path: candidate.path,
      source: candidate.source,
      brand,
      branded: isBrandedBrowser(brand),
      version,
    });
  }

  const selected = browsers[0] ?? null;
  if (!selected) {
    warnings.push(
      'No Chrome/Chromium/Edge executable found. Install Chromium or Chrome for Testing.',
    );
  } else if (selected.branded) {
    warnings.push(
      `Selected browser looks like branded ${selected.brand === 'edge' ? 'Edge' : 'Chrome'} (${selected.path}). ` +
        'Branded builds may ignore --load-extension, so the managed background browser can fail to load the extension.',
    );
  }
  if (selected?.version) {
    const major = Number.parseInt(selected.version.split('.')[0] ?? '', 10);
    if (Number.isFinite(major) && major < MIN_CHROME_MAJOR) {
      warnings.push(
        `Selected browser is ${selected.version}; the extension requires Chrome/Chromium ${MIN_CHROME_MAJOR}+.`,
      );
    }
  }

  if (!selected || selected.branded) {
    recommendations.push(
      `Install Chrome for Testing: ${CHROME_FOR_TESTING_COMMAND}`,
      'Then point the bridge at its executable: CHROME_MCP_BROWSER_PATH=<extracted chrome binary> (or --browser-path <path>)',
      'On Linux the binary is .../chrome-linux64/chrome; on macOS .../Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing; on Windows .../chrome.exe.',
      'Alternatively disable the managed background browser with --no-background (CHROME_MCP_BACKGROUND=0) and target your paired browser via instanceId: "user".',
    );
  }
  if (!envPath && selected) {
    recommendations.push(
      'Set CHROME_MCP_BROWSER_PATH explicitly when the bridge does not run from this repository.',
    );
  }

  return {
    platform,
    nodeVersion,
    browsers,
    selected,
    warnings,
    recommendations,
  };
}

/** Non-null when a probe fetch redirected or ended at a different URL. */
function probeResponseDeviation(response: any, expectedUrl: string): string | null {
  const status = Number(response?.status);
  if (Number.isFinite(status) && status >= 300 && status < 400) {
    return `HTTP ${status} redirect`;
  }
  const finalUrl = typeof response?.url === 'string' ? response.url : '';
  if (finalUrl && finalUrl !== expectedUrl) {
    return `final URL ${finalUrl} differs from ${expectedUrl}`;
  }
  return null;
}

/**
 * Ask an already-running local hub whether the paired extension is online.
 * Reuses the existing authenticated `/ask-extension` diagnostic probe; doctor
 * never starts a bridge or a background browser, so this only reports state.
 */
export async function probeExtensionOnline(options: {
  port: number;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<ExtensionProbeResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Math.max(100, options.timeoutMs ?? 3000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const baseUrl = `http://127.0.0.1:${options.port}`;
  try {
    // Prove the process on the port knows the pairing token before sending the
    // bearer header: a foreign process squatting on the port must never receive it.
    const nonce = generateNonce();
    const pingUrl = `${baseUrl}/ping?nonce=${nonce}`;
    const pingResponse = await fetchImpl(pingUrl, {
      signal: controller.signal,
      redirect: 'manual',
    });
    const pingDeviation = probeResponseDeviation(pingResponse, pingUrl);
    if (pingDeviation) {
      return {
        status: 'hub_unreachable',
        detail:
          `The process on 127.0.0.1:${options.port} did not answer /ping directly ` +
          `(${pingDeviation}); refusing to send the pairing token.`,
      };
    }
    let pingBody: any = null;
    try {
      pingBody = await pingResponse.json();
    } catch {
      // Non-JSON ping body cannot prove hub identity.
    }
    if (
      !pingResponse.ok ||
      pingBody?.message !== 'pong' ||
      typeof pingBody?.proof !== 'string' ||
      !verifyHubProof(options.token, nonce, pingBody.proof)
    ) {
      return {
        status: 'hub_unreachable',
        detail:
          `The process on 127.0.0.1:${options.port} could not prove the pairing token. ` +
          'Start the bridge hub, pair the extension, then rerun doctor.',
      };
    }

    const askUrl = `${baseUrl}/ask-extension`;
    const response = await fetchImpl(askUrl, {
      headers: { Authorization: `Bearer ${options.token}` },
      signal: controller.signal,
      redirect: 'manual',
    });
    const askDeviation = probeResponseDeviation(response, askUrl);
    if (askDeviation) {
      return {
        status: 'error',
        detail: `Unexpected /ask-extension response: ${askDeviation}`,
      };
    }
    let body: any = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON error body; fall back to the HTTP status below.
    }
    if (response.status === 401) {
      return {
        status: 'auth_error',
        detail:
          'The running hub rejected the pairing token; use the same CHROME_MCP_BRIDGE_TOKEN as that hub.',
      };
    }
    if (response.ok && body?.status === 'success') {
      return { status: 'online', detail: 'Paired extension answered the diagnostic probe.' };
    }
    if (response.status === 504) {
      return {
        status: 'offline',
        detail:
          'Hub is running but the extension did not answer (not paired, service worker stopped, or wrong extension id).',
      };
    }
    if (response.status === 500) {
      return {
        status: 'offline',
        detail:
          String(body?.message || body?.error || 'Hub could not reach the extension.') ||
          'Hub could not reach the extension.',
      };
    }
    return {
      status: 'error',
      detail: `Unexpected /ask-extension response: HTTP ${response.status}`,
    };
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      return {
        status: 'timeout',
        detail: `Extension probe timed out after ${timeoutMs}ms (hub or extension unresponsive).`,
      };
    }
    return {
      status: 'hub_unreachable',
      detail:
        `No bridge hub responded on 127.0.0.1:${options.port}. ` +
        'Start the bridge, pair the extension, then rerun doctor to check connectivity.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [];
  lines.push('ChromaBridge doctor');
  lines.push(`Node.js: ${report.nodeVersion}`);
  lines.push(`Platform: ${report.platform}`);
  if (report.browsers.length === 0) {
    lines.push('Browsers: none found');
  } else {
    lines.push('Browsers:');
    for (const browser of report.browsers) {
      const details = [browser.brand, browser.version ?? 'version unknown', browser.source].join(
        ', ',
      );
      lines.push(`  - ${browser.path} (${details})`);
    }
  }
  if (report.selected) {
    lines.push(
      `Selected background browser: ${report.selected.path} ` +
        `(${report.selected.brand}${report.selected.version ? ` ${report.selected.version}` : ''})` +
        `${report.selected.branded ? ' [may ignore --load-extension]' : ''}`,
    );
  } else {
    lines.push('Selected background browser: none');
  }
  if (report.warnings.length > 0) {
    lines.push('Warnings:');
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  if (report.extension) {
    lines.push(`Extension: ${report.extension.status} - ${report.extension.detail}`);
  }
  if (report.recommendations.length > 0) {
    lines.push('Recommendations:');
    for (const recommendation of report.recommendations) lines.push(`  - ${recommendation}`);
  }
  return lines.join('\n');
}
