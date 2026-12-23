#!/usr/bin/env node
/**
 * Real-Chrome anti-detection benchmark for ChromaBridge (opt-in stealth mode).
 *
 * Covers:
 *   - env-driven stealth defaults (CHROME_MCP_STEALTH=1 + timezone/locale)
 *   - per-start stealth:false opt-out keeps the legacy headless behavior
 *   - per-start stealth:true with configurable timezone/locale
 *   - navigator.webdriver, User-Agent / UA-CH, window size, WebGL renderer
 *   - chrome_click_element trusted:true (CDP isTrusted=true) vs default synthetic
 *
 * Uses the same environment variables as `browser-smoke.mjs`
 * (CHROME_MCP_E2E_CHROMIUM, CHROME_MCP_E2E_EXTENSION_PATH,
 * CHROME_MCP_E2E_BRIDGE_PATH, CHROME_MCP_E2E_REQUIRE, CHROME_MCP_E2E_SKIP,
 * CHROME_MCP_E2E_KEEP_TMP, CHROME_MCP_E2E_TIMEOUT_MS).
 */
import { spawn } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REQUEST_TIMEOUT_MS = positiveInt(process.env.CHROME_MCP_E2E_TIMEOUT_MS, 120_000);
const KEEP_TMP = process.env.CHROME_MCP_E2E_KEEP_TMP === '1';
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function waitFor(predicate, timeoutMs, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  if (lastError) throw lastError;
  return null;
}

function isExecutable(file) {
  try {
    accessSync(file, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(names) {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = join(dir, name);
      if (existsSync(candidate) && isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function resolveChromium() {
  const explicit = [process.env.CHROME_MCP_E2E_CHROMIUM, process.env.CHROME_MCP_BROWSER_PATH].find(
    (value) => typeof value === 'string' && value.trim(),
  );
  if (explicit) {
    const resolved = resolve(explicit.trim());
    return isExecutable(resolved) ? resolved : null;
  }
  const names =
    process.platform === 'win32'
      ? ['chrome.exe', 'chromium.exe', 'msedge.exe']
      : ['chromium', 'chromium-browser', 'google-chrome-stable', 'google-chrome', 'chrome'];
  const systemCandidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        ]
      : process.platform === 'linux'
        ? [
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/snap/bin/chromium',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
          ]
        : [];
  for (const candidate of systemCandidates) {
    if (existsSync(candidate) && isExecutable(candidate)) return candidate;
  }
  return findOnPath(names);
}

function isExtensionDir(dir) {
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return manifest?.manifest_version === 3 && typeof manifest?.action === 'object';
  } catch {
    return false;
  }
}

function resolveExtensionPath() {
  const explicit = process.env.CHROME_MCP_E2E_EXTENSION_PATH;
  if (explicit && explicit.trim()) {
    const resolved = resolve(explicit.trim());
    return isExtensionDir(resolved) ? resolved : null;
  }
  for (const candidate of [
    join(REPO_ROOT, 'app', 'chrome-extension', '.output', 'chrome-mv3'),
    join(REPO_ROOT, 'extension'),
  ]) {
    if (isExtensionDir(candidate)) return candidate;
  }
  return null;
}

function resolveBridgePath() {
  const explicit = process.env.CHROME_MCP_E2E_BRIDGE_PATH;
  if (explicit && explicit.trim()) {
    const resolved = resolve(explicit.trim());
    return existsSync(resolved) ? resolved : null;
  }
  const candidates = [
    join(REPO_ROOT, 'app', 'native-server', 'dist-standalone', 'chromabridge-bridge.mjs'),
  ];
  try {
    const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    if (rootPkg?.version) {
      candidates.push(
        join(
          REPO_ROOT,
          'releases',
          `v${rootPkg.version}`,
          `chromabridge-bridge-v${rootPkg.version}.mjs`,
        ),
      );
    }
  } catch {
    // optional release fallback
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function skipOrFail(reasons) {
  const detail = [
    'E2E stealth prerequisites are missing:',
    ...reasons.map((reason) => `  - ${reason}`),
    '',
    'Build the standalone artifacts first: pnpm build:standalone',
    'Install Chromium or set CHROME_MCP_E2E_CHROMIUM=/path/to/chromium (Chrome/Chromium 116+).',
  ].join('\n');
  if (process.env.CHROME_MCP_E2E_REQUIRE === '1') {
    console.error(`E2E STEALTH FAIL: ${detail}`);
    process.exit(1);
  }
  console.log(`E2E STEALTH SKIP: ${detail}`);
  process.exit(0);
}

const chromiumPath = resolveChromium();
const extensionPath = resolveExtensionPath();
const bridgePath = resolveBridgePath();

if (process.env.CHROME_MCP_E2E_SKIP === '1') {
  console.log('E2E STEALTH SKIP: CHROME_MCP_E2E_SKIP=1');
  process.exit(0);
}
const missing = [];
if (!chromiumPath) missing.push('no Chrome/Chromium executable found');
if (!extensionPath) missing.push('unpacked extension build not found');
if (!bridgePath) missing.push('bridge bundle not found');
if (missing.length > 0) skipOrFail(missing);

const STEALTH_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E Stealth Fixture</title>
<style>body{font:16px system-ui,sans-serif;margin:20px} button{min-width:160px;min-height:32px}</style>
</head><body><main>
  <h1>Stealth fixture</h1>
  <button id="trusted-btn" type="button">Trusted target</button>
  <div id="out" role="status">idle</div>
</main>
<script>
  window.__clickEvents = [];
  const btn = document.getElementById('trusted-btn');
  btn.addEventListener('click', (event) => {
    window.__clickEvents.push({
      type: event.type,
      isTrusted: event.isTrusted,
      x: event.clientX,
      y: event.clientY,
      detail: event.detail,
    });
    document.getElementById('out').textContent = String(event.isTrusted);
  });
</script>
</body></html>`;

function startFixtureServer() {
  const server = createHttpServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname !== '/stealth') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(STEALTH_PAGE);
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolveServer({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createNetServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

class McpClient {
  constructor(child) {
    this.child = child;
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = '';
    this.closed = false;
    this.child.stderr?.on('data', (data) => {
      this.stderr += String(data);
      if (this.stderr.length > 40_000) this.stderr = this.stderr.slice(-40_000);
    });
    this.child.on?.('exit', () => {
      this.closed = true;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`bridge exited while waiting for response id=${id}`));
      }
      this.pending.clear();
    });
    this.rl = createInterface({ input: child.stdout });
    this.rl.on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (message?.id !== undefined && this.pending.has(message.id)) {
        const entry = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        entry.resolve(message);
      }
    });
  }

  request(method, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (this.closed) return Promise.reject(new Error(`bridge closed before ${method}`));
    const id = this.nextId++;
    return new Promise((resolveRequest, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`timeout waiting for ${method} id=${id}; stderr: ${this.stderr.slice(-800)}`),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveRequest, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async initialize() {
    const response = await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'chromabridge-e2e-stealth', version: '1.0.0' },
    });
    if (response.error) throw new Error(`initialize failed: ${JSON.stringify(response.error)}`);
    this.notify('notifications/initialized', {});
  }

  async callTool(name, args = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    const response = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    if (response.error) throw new Error(`${name} rpc error: ${JSON.stringify(response.error)}`);
    const result = response.result ?? {};
    const text = (result.content ?? [])
      .filter((item) => item?.type === 'text')
      .map((item) => item.text)
      .join('\n');
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { raw: result, isError: result.isError === true, text, json };
  }
}

const tmpRoot = mkdtempSync(join(tmpdir(), 'chrome-mcp-e2e-stealth-'));
const tempHome = join(tmpRoot, 'home');
const emptyCwd = join(tmpRoot, 'empty-cwd');
mkdirSync(tempHome, { recursive: true });
mkdirSync(emptyCwd, { recursive: true });
const configPath = join(tmpRoot, 'empty-config.json');
writeFileSync(configPath, '{"security":{}}\n');

const results = [];
function check(name, pass, detail) {
  const ok = pass === true;
  results.push({ name, pass: ok, detail });
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' :: ' + JSON.stringify(detail)}`,
  );
  return ok;
}

function buildChildEnv(extra = {}) {
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) {
    if (key.startsWith('CHROME_MCP_')) delete childEnv[key];
  }
  childEnv.TMPDIR = tmpRoot;
  childEnv.TMP = tmpRoot;
  childEnv.TEMP = tmpRoot;
  if (process.platform !== 'win32') {
    childEnv.HOME = tempHome;
    childEnv.XDG_CONFIG_HOME = join(tempHome, '.config');
  }
  if (process.env.CHROME_MCP_BACKGROUND_NO_SANDBOX === '1') {
    childEnv.CHROME_MCP_BACKGROUND_NO_SANDBOX = '1';
  }
  Object.assign(childEnv, extra);
  return childEnv;
}

async function spawnBridge(extraEnv = {}) {
  const token = randomBytes(16).toString('hex');
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [
      bridgePath,
      '--stdio',
      '--port',
      String(port),
      '--config',
      configPath,
      '--background-idle-minutes',
      '0',
      '--browser-path',
      chromiumPath,
      '--extension-path',
      extensionPath,
    ],
    {
      cwd: emptyCwd,
      env: buildChildEnv({ ...extraEnv, CHROME_MCP_BRIDGE_TOKEN: token }),
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  const handle = { child, client: new McpClient(child) };
  await handle.client.initialize();
  return handle;
}

async function stopBridge(handle) {
  if (!handle) return;
  try {
    await handle.client.callTool(
      'chrome_background_browser',
      { action: 'stop', all: true },
      15_000,
    );
  } catch {
    // ignore
  }
  try {
    handle.child.stdin.end();
    handle.child.kill('SIGTERM');
  } catch {
    // ignore
  }
  const exited = await waitFor(
    () => handle.child.exitCode !== null || handle.child.signalCode !== null,
    5000,
  );
  if (!exited) {
    try {
      handle.child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  await sleep(250);
}

const FINGERPRINT_JS = `return (() => {
  const canvas = document.createElement('canvas');
  let webgl = null;
  try {
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      webgl = {
        vendor: gl.getParameter(gl.VENDOR),
        renderer: gl.getParameter(gl.RENDERER),
        unmaskedVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
        unmaskedRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      };
    }
  } catch (error) {
    webgl = { error: String(error) };
  }
  return {
    webdriver: navigator.webdriver,
    userAgent: navigator.userAgent,
    brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
    platform: navigator.userAgentData ? navigator.userAgentData.platform : null,
    language: navigator.language,
    languages: navigator.languages,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    window: {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      outerWidth: window.outerWidth,
      outerHeight: window.outerHeight,
      screenX: window.screenX,
      screenY: window.screenY,
      visibility: document.visibilityState,
    },
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
    },
    dpr: window.devicePixelRatio,
    webgl,
  };
})();`;

async function openFixture(bridge, instanceId) {
  const nav = await bridge.client.callTool('chrome_navigate', {
    url: `${fixture.url}/stealth`,
    instanceId,
  });
  const tabId = nav.json?.tabId;
  if (nav.isError || !Number.isInteger(tabId)) {
    throw new Error(`navigate failed: ${nav.text.slice(0, 300)}`);
  }
  await bridge.client.callTool('chrome_wait_for', {
    tabId,
    instanceId,
    selector: '#trusted-btn',
    timeoutMs: 10_000,
  });
  // Headless=new populates outerWidth/outerHeight asynchronously after the
  // window is mapped; wait briefly so the fingerprint reads settled geometry.
  await waitFor(
    async () => {
      const probe = await bridge.client.callTool('chrome_javascript', {
        tabId,
        instanceId,
        code: 'return { outerWidth: window.outerWidth, outerHeight: window.outerHeight };',
      });
      const value = parseJsValue(probe.json?.result);
      return Number(value?.outerWidth) > 0 && Number(value?.outerHeight) > 0 ? value : null;
    },
    3000,
    100,
  );
  const evaluated = await bridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: FINGERPRINT_JS,
  });
  return {
    tabId,
    fingerprint: parseJsValue(evaluated.json?.result),
    evalError: evaluated.isError,
  };
}

const STEALTH_WIDTHS = new Set([1280, 1366, 1440, 1536, 1920]);

function parseJsValue(value) {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function checkStealthFingerprint(label, fp, expected) {
  check(`${label}: navigator.webdriver is false`, fp?.webdriver === false, {
    webdriver: fp?.webdriver,
  });
  check(
    `${label}: User-Agent drops HeadlessChrome`,
    typeof fp?.userAgent === 'string' &&
      /Chrome\/\d+/.test(fp.userAgent) &&
      !/HeadlessChrome/i.test(fp.userAgent),
    { userAgent: fp?.userAgent },
  );
  const brands = Array.isArray(fp?.brands) ? fp.brands : [];
  check(
    `${label}: UA-CH brands do not advertise HeadlessChrome`,
    brands.every((entry) => !/headless/i.test(String(entry?.brand ?? ''))),
    { brands },
  );
  const innerWidth = Number(fp?.window?.innerWidth);
  const innerHeight = Number(fp?.window?.innerHeight);
  check(
    `${label}: window viewport uses a realistic desktop preset`,
    STEALTH_WIDTHS.has(innerWidth) && innerHeight >= 600 && innerHeight <= 1200,
    { window: fp?.window },
  );
  const outerWidth = Number(fp?.window?.outerWidth);
  const outerHeight = Number(fp?.window?.outerHeight);
  const screenWidth = Number(fp?.screen?.width);
  const screenHeight = Number(fp?.screen?.height);
  check(
    `${label}: emulated screen covers the window viewport`,
    screenWidth >= innerWidth &&
      screenHeight >= innerHeight &&
      screenWidth === innerWidth &&
      screenWidth > 0 &&
      screenHeight > 0,
    { screen: fp?.screen, window: fp?.window },
  );
  check(
    `${label}: outer window geometry is non-zero and matches the screen`,
    Number.isFinite(outerWidth) &&
      Number.isFinite(outerHeight) &&
      outerWidth >= innerWidth &&
      outerHeight >= innerHeight &&
      outerWidth === screenWidth &&
      outerHeight === screenHeight,
    { screen: fp?.screen, window: fp?.window },
  );
  check(`${label}: timezone is configurable`, fp?.timezone === expected.timezone, {
    timezone: fp?.timezone,
    expected: expected.timezone,
  });
  check(`${label}: locale is configurable`, fp?.language === expected.locale, {
    language: fp?.language,
    expected: expected.locale,
  });
  const webgl = fp?.webgl ?? null;
  const webglAvailable =
    webgl &&
    !webgl.error &&
    (typeof webgl.renderer === 'string' || typeof webgl.unmaskedRenderer === 'string');
  const renderer = webgl?.unmaskedRenderer ?? webgl?.renderer ?? null;
  if (webglAvailable) {
    check(
      `${label}: WebGL renderer is reported without headless markers`,
      typeof renderer === 'string' && renderer.length > 0 && !/HeadlessChrome/i.test(renderer),
      { webgl },
    );
  } else {
    // Headless environments without SwiftShader/GPU may have no WebGL context;
    // that is not a stealth regression, so only fail when a context exists but
    // reports a nonsensical renderer.
    check(`${label}: WebGL renderer check skipped (no WebGL context)`, true, { webgl });
  }
}

const fixture = await startFixtureServer();
const bridges = [];
let fatalError = null;
try {
  // -------------------------------------------------------------------------
  // Part 1: env-driven stealth defaults, opt-out, and per-start overrides
  // -------------------------------------------------------------------------
  const envBridge = await spawnBridge({
    CHROME_MCP_STEALTH: '1',
    CHROME_MCP_STEALTH_TIMEZONE: 'Europe/Berlin',
    CHROME_MCP_STEALTH_LOCALE: 'de-DE',
  });
  bridges.push(envBridge);

  const envStart = await envBridge.client.callTool('chrome_background_browser', {
    action: 'start',
    count: 1,
  });
  const envBg = envStart.json?.backgrounds?.[0];
  check(
    'CHROME_MCP_STEALTH=1 enables stealth with env timezone/locale',
    envStart.isError !== true &&
      typeof envBg?.instanceId === 'string' &&
      envBg?.stealth === true &&
      envBg?.timezone === 'Europe/Berlin' &&
      envBg?.locale === 'de-DE',
    {
      instanceId: envBg?.instanceId ?? null,
      stealth: envBg?.stealth ?? null,
      timezone: envBg?.timezone ?? null,
      locale: envBg?.locale ?? null,
      lastError: envBg?.lastError ?? null,
    },
  );
  if (typeof envBg?.instanceId !== 'string') {
    throw new Error('env stealth background browser did not start');
  }
  const envOpen = await openFixture(envBridge, envBg.instanceId);
  checkStealthFingerprint('env stealth', envOpen.fingerprint, {
    timezone: 'Europe/Berlin',
    locale: 'de-DE',
  });

  await envBridge.client.callTool('chrome_background_browser', { action: 'stop', all: true });
  await sleep(400);

  const defaultStart = await envBridge.client.callTool('chrome_background_browser', {
    action: 'start',
    count: 1,
    stealth: false,
  });
  const defaultBg = defaultStart.json?.backgrounds?.[0];
  check(
    'stealth:false opts out of the env default',
    defaultStart.isError !== true &&
      typeof defaultBg?.instanceId === 'string' &&
      defaultBg?.stealth === false,
    {
      instanceId: defaultBg?.instanceId ?? null,
      stealth: defaultBg?.stealth ?? null,
      lastError: defaultBg?.lastError ?? null,
    },
  );
  if (typeof defaultBg?.instanceId === 'string') {
    const defaultOpen = await openFixture(envBridge, defaultBg.instanceId);
    const fp = defaultOpen.fingerprint;
    check(
      'default headless keeps the legacy HeadlessChrome UA and fixed viewport',
      typeof fp?.userAgent === 'string' &&
        /HeadlessChrome/i.test(fp.userAgent) &&
        Number(fp?.window?.innerWidth) === 1280,
      { userAgent: fp?.userAgent, window: fp?.window },
    );
  }
  await envBridge.client.callTool('chrome_background_browser', { action: 'stop', all: true });
  await sleep(400);

  const paramStart = await envBridge.client.callTool('chrome_background_browser', {
    action: 'start',
    count: 1,
    stealth: true,
    timezone: 'America/New_York',
    locale: 'zh-CN',
  });
  const paramBg = paramStart.json?.backgrounds?.[0];
  check(
    'per-start stealth:true overrides env timezone/locale',
    paramStart.isError !== true &&
      typeof paramBg?.instanceId === 'string' &&
      paramBg?.stealth === true &&
      paramBg?.timezone === 'America/New_York' &&
      paramBg?.locale === 'zh-CN',
    {
      instanceId: paramBg?.instanceId ?? null,
      stealth: paramBg?.stealth ?? null,
      timezone: paramBg?.timezone ?? null,
      locale: paramBg?.locale ?? null,
      lastError: paramBg?.lastError ?? null,
    },
  );
  if (typeof paramBg?.instanceId !== 'string') {
    throw new Error('param stealth background browser did not start');
  }
  const instanceId = paramBg.instanceId;
  const opened = await openFixture(envBridge, instanceId);
  const fp = opened.fingerprint;
  check(
    'stealth fingerprint evaluates cleanly in the page',
    opened.evalError !== true && fp && typeof fp === 'object',
    { evalError: opened.evalError, fingerprint: fp ?? null },
  );
  checkStealthFingerprint('param stealth', fp, {
    timezone: 'America/New_York',
    locale: 'zh-CN',
  });

  // -------------------------------------------------------------------------
  // Part 2: trusted CDP click vs default synthetic click
  // -------------------------------------------------------------------------
  const tabId = opened.tabId;
  const syntheticClick = await envBridge.client.callTool('chrome_click_element', {
    tabId,
    instanceId,
    selector: '#trusted-btn',
  });
  const afterSynthetic = await envBridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'return window.__clickEvents || [];',
  });
  const syntheticResult = parseJsValue(afterSynthetic.json?.result);
  const syntheticEvents = Array.isArray(syntheticResult) ? syntheticResult : [];
  const syntheticLast = syntheticEvents[syntheticEvents.length - 1];
  check(
    'default chrome_click_element dispatches synthetic events (isTrusted=false)',
    syntheticClick.isError !== true &&
      syntheticLast &&
      syntheticLast.isTrusted === false &&
      /^events/.test(String(syntheticClick.json?.strategy ?? '')),
    {
      clickError: syntheticClick.isError,
      strategy: syntheticClick.json?.strategy ?? null,
      event: syntheticLast ?? null,
    },
  );

  await envBridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'window.__clickEvents = []; return true;',
  });
  const trustedClick = await envBridge.client.callTool('chrome_click_element', {
    tabId,
    instanceId,
    selector: '#trusted-btn',
    trusted: true,
  });
  const afterTrusted = await envBridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'return window.__clickEvents || [];',
  });
  const trustedResult = parseJsValue(afterTrusted.json?.result);
  const trustedEvents = Array.isArray(trustedResult) ? trustedResult : [];
  const trustedLast = trustedEvents[trustedEvents.length - 1];
  check(
    'chrome_click_element trusted:true dispatches a CDP click (isTrusted=true)',
    trustedClick.isError !== true &&
      trustedClick.json?.trusted === true &&
      trustedClick.json?.transport === 'cdp' &&
      trustedLast &&
      trustedLast.isTrusted === true &&
      trustedLast.x > 0 &&
      trustedLast.y > 0,
    {
      clickError: trustedClick.isError,
      payload: trustedClick.json ?? null,
      event: trustedLast ?? null,
      text: trustedClick.text.slice(0, 300),
    },
  );

  await envBridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'window.__clickEvents = []; return true;',
  });
  const labelTrustedClick = await envBridge.client.callTool('chrome_click_element', {
    tabId,
    instanceId,
    label: 'Trusted target',
    role: 'button',
    trusted: true,
  });
  const afterLabelTrusted = await envBridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'return window.__clickEvents || [];',
  });
  const labelTrustedResult = parseJsValue(afterLabelTrusted.json?.result);
  const labelTrustedEvents = Array.isArray(labelTrustedResult) ? labelTrustedResult : [];
  const labelTrustedLast = labelTrustedEvents[labelTrustedEvents.length - 1];
  check(
    'trusted click also works by label (ref path)',
    labelTrustedClick.isError !== true &&
      labelTrustedLast?.isTrusted === true &&
      labelTrustedClick.json?.clickMethod === 'label',
    {
      clickError: labelTrustedClick.isError,
      clickMethod: labelTrustedClick.json?.clickMethod ?? null,
      event: labelTrustedLast ?? null,
      text: labelTrustedClick.text.slice(0, 240),
    },
  );

  const toolsList = await envBridge.client.request('tools/list', {});
  const tools = toolsList.result?.tools ?? [];
  const clickSchema = tools.find((tool) => tool.name === 'chrome_click_element');
  const bgSchema = tools.find((tool) => tool.name === 'chrome_background_browser');
  check(
    'tools/list advertises trusted and stealth options',
    clickSchema?.inputSchema?.properties?.trusted?.type === 'boolean' &&
      bgSchema?.inputSchema?.properties?.stealth?.type === 'boolean' &&
      bgSchema?.inputSchema?.properties?.timezone?.type === 'string' &&
      bgSchema?.inputSchema?.properties?.locale?.type === 'string' &&
      bgSchema?.inputSchema?.properties?.userAgent?.type === 'string',
    {
      trustedType: clickSchema?.inputSchema?.properties?.trusted?.type ?? null,
      stealthType: bgSchema?.inputSchema?.properties?.stealth?.type ?? null,
      userAgentType: bgSchema?.inputSchema?.properties?.userAgent?.type ?? null,
    },
  );
} catch (error) {
  fatalError = error;
  check('stealth benchmark completed without an unexpected exception', false, {
    error: String(error?.stack || error),
    stderrTail: bridges[0]?.client?.stderr?.slice(-1200) ?? null,
  });
} finally {
  for (const handle of bridges) {
    await stopBridge(handle);
  }
  try {
    fixture.server.close();
  } catch {
    // ignore
  }
  if (KEEP_TMP) {
    console.log(`E2E_STEALTH_TMPDIR=${tmpRoot} kept=true`);
  } else {
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.log(`E2E_STEALTH_CLEANUP_WARN=${String(error)}`);
    }
    console.log(`E2E_STEALTH_TMPDIR=${tmpRoot} removed=${!existsSync(tmpRoot)}`);
  }
}

const failed = results.filter((entry) => !entry.pass);
console.log(
  `E2E STEALTH SUMMARY total=${results.length} passed=${results.length - failed.length} failed=${failed.length}`,
);
if (failed.length > 0)
  console.log('E2E_STEALTH_FAILED=' + JSON.stringify(failed.map((entry) => entry.name)));
process.exitCode = failed.length > 0 || fatalError ? 1 : 0;
