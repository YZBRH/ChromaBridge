#!/usr/bin/env node
/**
 * Minimal real-Chrome E2E smoke suite for ChromaBridge.
 *
 * Covers the bridge over stdio (`initialize` + `tools/list` + tool calls), the
 * managed background browser, page audits (report / frames / focus), annotated
 * screenshots, multi-instance isolation and temporary-profile cleanup, plus the
 * fail-fast path when the unpacked extension directory is missing.
 *
 * Configuration (all optional):
 *   CHROME_MCP_E2E_CHROMIUM        Chrome/Chromium/Chrome-for-Testing executable
 *                                  (fallback: CHROME_MCP_BROWSER_PATH, then PATH/system)
 *   CHROME_MCP_E2E_EXTENSION_PATH  unpacked extension dir (default:
 *                                  app/chrome-extension/.output/chrome-mv3)
 *   CHROME_MCP_E2E_BRIDGE_PATH     single-file bridge bundle (default:
 *                                  app/native-server/dist-standalone/chromabridge-bridge.mjs,
 *                                  then releases/v<version>/...)
 *   CHROME_MCP_E2E_REQUIRE=1       fail instead of skipping when prerequisites are missing
 *   CHROME_MCP_E2E_SKIP=1          skip unconditionally
 *   CHROME_MCP_E2E_KEEP_TMP=1      keep the temporary directory for debugging
 *   CHROME_MCP_E2E_TIMEOUT_MS      per-request timeout (default 120000)
 *
 * The suite spawns its own bridge, fixture HTTP server and Chromium instances.
 * Temporary profiles and the bridge are always cleaned up.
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
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const REQUEST_TIMEOUT_MS = positiveInt(process.env.CHROME_MCP_E2E_TIMEOUT_MS, 120_000);
const KEEP_TMP = process.env.CHROME_MCP_E2E_KEEP_TMP === '1';

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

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
  const pathValue = process.env.PATH || '';
  for (const dir of pathValue.split(delimiter)) {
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
  const candidates = [
    join(REPO_ROOT, 'app', 'chrome-extension', '.output', 'chrome-mv3'),
    join(REPO_ROOT, 'extension'),
  ];
  for (const candidate of candidates) {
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
    // release fallback is optional
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function skipOrFail(reasons) {
  const detail = [
    'E2E prerequisites are missing:',
    ...reasons.map((reason) => `  - ${reason}`),
    '',
    'Build the standalone artifacts first: pnpm build:standalone',
    'Install Chromium or set CHROME_MCP_E2E_CHROMIUM=/path/to/chromium (Chrome/Chromium 116+;',
    'prefer Chromium or Chrome for Testing because branded Chrome may ignore --load-extension).',
    'Or set CHROME_MCP_E2E_EXTENSION_PATH / CHROME_MCP_E2E_BRIDGE_PATH explicitly.',
  ].join('\n');
  if (process.env.CHROME_MCP_E2E_REQUIRE === '1') {
    console.error(`E2E FAIL: ${detail}`);
    process.exit(1);
  }
  console.log(`E2E SKIP: ${detail}`);
  process.exit(0);
}

const chromiumPath = resolveChromium();
const extensionPath = resolveExtensionPath();
const bridgePath = resolveBridgePath();

if (process.env.CHROME_MCP_E2E_SKIP === '1') {
  console.log('E2E SKIP: CHROME_MCP_E2E_SKIP=1');
  process.exit(0);
}

const missing = [];
if (!chromiumPath) {
  missing.push(
    'no Chrome/Chromium executable found (set CHROME_MCP_E2E_CHROMIUM or install Chromium/Chrome 116+)',
  );
}
if (!extensionPath) {
  missing.push(
    `unpacked extension build not found at ${join(REPO_ROOT, 'app/chrome-extension/.output/chrome-mv3')} (run pnpm build:standalone or set CHROME_MCP_E2E_EXTENSION_PATH)`,
  );
}
if (!bridgePath) {
  missing.push(
    `bridge bundle not found at ${join(REPO_ROOT, 'app/native-server/dist-standalone/chromabridge-bridge.mjs')} (run pnpm build:standalone or set CHROME_MCP_E2E_BRIDGE_PATH)`,
  );
}
if (missing.length > 0) skipOrFail(missing);

const tmpRoot = mkdtempSync(join(tmpdir(), 'chrome-mcp-e2e-'));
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

function buildChildEnv(extra = {}) {
  const childEnv = { ...process.env };
  const noSandbox = process.env.CHROME_MCP_BACKGROUND_NO_SANDBOX;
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
  if (noSandbox === '1') childEnv.CHROME_MCP_BACKGROUND_NO_SANDBOX = '1';
  Object.assign(childEnv, extra);
  return childEnv;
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
        entry.reject(
          new Error(
            `bridge exited while waiting for response id=${id}; stderr tail: ${this.stderr.slice(-1200)}`,
          ),
        );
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
          new Error(
            `timeout after ${timeoutMs}ms waiting for ${method} id=${id}; stderr tail: ${this.stderr.slice(-1200)}`,
          ),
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
      clientInfo: { name: 'chrome-mcp-plus-e2e', version: '1.0.0' },
    });
    if (response.error) throw new Error(`initialize failed: ${JSON.stringify(response.error)}`);
    this.notify('notifications/initialized', {});
    return response.result;
  }

  async callTool(name, args = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    const response = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    if (response.error) {
      throw new Error(`${name} rpc error: ${JSON.stringify(response.error)}`);
    }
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
    return {
      raw: result,
      isError: result.isError === true,
      text,
      json,
      content: result.content ?? [],
    };
  }
}

function spawnBridge({
  bundle,
  token,
  port,
  extension = extensionPath,
  extraEnv = {},
  cwd = emptyCwd,
}) {
  const args = [
    bundle,
    '--stdio',
    '--port',
    String(port),
    '--config',
    configPath,
    '--background-idle-minutes',
    '0',
    '--browser-path',
    chromiumPath,
  ];
  if (extension) args.push('--extension-path', extension);
  const child = spawn(process.execPath, args, {
    cwd,
    env: buildChildEnv({ ...extraEnv, CHROME_MCP_BRIDGE_TOKEN: token }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return { child, client: new McpClient(child), token, port };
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
    // bridge may already be gone
  }
  try {
    handle.child.stdin.end();
  } catch {
    // ignore
  }
  try {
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
  await sleep(300);
}

// 1x1 transparent PNG for the deliberate missing-alt audit fixture.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const AUDIT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E Audit Fixture</title>
<style>
  body { font: 16px system-ui, sans-serif; margin: 20px; }
  button:focus-visible, a:focus-visible, input:focus-visible { outline: 2px solid #06c; outline-offset: 2px; }
  .bare:focus-visible { outline: none; }
  iframe { display: block; width: 320px; height: 160px; margin-top: 8px; border: 1px solid #ccc; }
</style></head><body><main>
  <h1>Audit fixture</h1>
  <button id="first-btn">First button</button>
  <a id="link" href="#section">A link</a>
  <input id="name" type="text" aria-label="Name field">
  <button id="bare-btn" class="bare">Bare button</button>
  <img id="no-alt" src="/pixel.png" width="10" height="10">
  <iframe id="frame-a" title="Frame A" src="/audit-frame"></iframe>
</main></body></html>`;

const FRAME_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E Frame Fixture</title>
<style>
  button:focus-visible, input:focus-visible { outline: 2px solid #06c; outline-offset: 2px; }
</style></head><body>
  <button id="frame-btn">Frame button</button>
  <input id="frame-input" type="text" aria-label="Frame input">
</body></html>`;

const ANNOTATE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E Annotate Fixture</title>
<style>
  body { font: 16px system-ui, sans-serif; margin: 20px; }
  button, a, input, select, textarea, summary, [role=button], [contenteditable] {
    display: block; margin: 8px 0; min-width: 140px; min-height: 26px;
  }
</style></head><body>
  <h1>Annotate fixture</h1>
  <button id="b1" aria-label="Primary action">Save</button>
  <a id="l1" href="/docs" aria-label="Docs link">Docs</a>
  <input id="i1" placeholder="Email address">
  <select id="s1" aria-label="Choose color"><option>Red</option><option>Blue</option></select>
  <textarea id="t1" aria-label="Notes">hello</textarea>
  <details><summary id="sum1">More</summary><p>details body</p></details>
  <div id="rb" role="button" tabindex="0">Custom button</div>
  <button id="dis" disabled>Disabled</button>
  <button id="hid" style="display:none">Hidden</button>
  <div id="ce" contenteditable="true" aria-label="Editor">Edit</div>
</body></html>`;

const ISO_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E Isolation Fixture</title></head>
<body><h1>Isolation fixture</h1><button id="iso-btn">Iso button</button></body></html>`;

const DEBUG_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E Debug Fixture</title></head>
<body><h1>Debug fixture</h1><button id="debug-btn">Trigger</button>
<script src="/debug-target.js"></script></body></html>`;

const DEBUG_SCRIPT = `window.__debugTarget = function debugTarget(n) {
  const doubled = n * 2;
  return doubled + 1;
};
`;

function startFixtureServer() {
  const server = createHttpServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/pixel.png') {
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
      res.end(TINY_PNG);
      return;
    }
    if (pathname === '/debug-target.js') {
      res.writeHead(200, {
        'content-type': 'application/javascript; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(DEBUG_SCRIPT);
      return;
    }
    const pages = {
      '/audit': AUDIT_PAGE,
      '/audit-frame': FRAME_PAGE,
      '/annotate': ANNOTATE_PAGE,
      '/iso': ISO_PAGE,
      '/debug': DEBUG_PAGE,
    };
    const body = pages[pathname];
    if (!body) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
  });
  return new Promise((resolveServer, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

const fixture = await startFixtureServer();
const trackedPids = new Set();
const bridges = [];
let mainBridge = null;
let failBridge = null;
let fatalError = null;

function trackBackgrounds(payload) {
  const list = payload?.backgrounds ?? [];
  for (const entry of list) {
    const pid = entry?.pid ?? entry?.background?.pid;
    if (Number.isInteger(pid) && pid > 0) trackedPids.add(pid);
  }
}

try {
  // -------------------------------------------------------------------------
  // Phase 1: stdio bridge, tools/list, page audit report/frames/focus
  // -------------------------------------------------------------------------
  const token = randomBytes(16).toString('hex');
  const port = await freePort();
  mainBridge = spawnBridge({ bundle: bridgePath, token, port });
  bridges.push(mainBridge);
  await mainBridge.client.initialize();

  const listResponse = await mainBridge.client.request('tools/list', {});
  const tools = listResponse.result?.tools ?? [];
  const toolNames = new Set(tools.map((tool) => tool.name));
  check('tools/list returns the full tool set', toolNames.size >= 52, { count: tools.length });
  check(
    'tools/list exposes background, audit, screenshot and javascript tools',
    [
      'chrome_background_browser',
      'chrome_page_audit',
      'chrome_screenshot',
      'chrome_javascript',
    ].every((name) => toolNames.has(name)),
    { count: tools.length },
  );
  const auditTool = tools.find((tool) => tool.name === 'chrome_page_audit');
  const auditActions = auditTool?.inputSchema?.properties?.action?.enum ?? [];
  check(
    'page_audit schema advertises report/frames/focus',
    ['report', 'frames', 'focus'].every((action) => auditActions.includes(action)),
    { actions: auditActions },
  );
  const screenshotTool = tools.find((tool) => tool.name === 'chrome_screenshot');
  check(
    'screenshot schema advertises annotate',
    screenshotTool?.inputSchema?.properties?.annotate?.type === 'boolean',
    { annotate: screenshotTool?.inputSchema?.properties?.annotate?.type ?? null },
  );

  const startSingle = await mainBridge.client.callTool('chrome_background_browser', {
    action: 'start',
    count: 1,
  });
  const singleBg = startSingle.json?.backgrounds ?? [];
  trackBackgrounds(startSingle.json);
  const singleId = singleBg[0]?.instanceId;
  check(
    'default background instance starts and connects',
    startSingle.isError !== true &&
      singleBg.length === 1 &&
      typeof singleId === 'string' &&
      singleBg[0]?.connected === true,
    {
      isError: startSingle.isError,
      ids: singleBg.map((b) => b.instanceId),
      lastErrors: singleBg.map((b) => b.lastError),
    },
  );

  // Default routing (no instanceId) must reach the managed background browser.
  const navAudit = await mainBridge.client.callTool('chrome_navigate', {
    url: `${fixture.url}/audit`,
    background: true,
  });
  const auditTabId = navAudit.json?.tabId;
  check(
    'navigate without instanceId routes to the default background browser',
    navAudit.isError !== true && Number.isInteger(auditTabId),
    { isError: navAudit.isError, tabId: auditTabId, text: navAudit.text.slice(0, 200) },
  );
  if (!Number.isInteger(auditTabId)) throw new Error('audit navigation did not return a tabId');

  const waitAudit = await mainBridge.client.callTool('chrome_wait_for', {
    tabId: auditTabId,
    selector: '#first-btn',
    timeoutMs: 10_000,
  });
  check('audit fixture page loads', waitAudit.isError !== true, {
    text: waitAudit.text.slice(0, 200),
  });

  const framesPayload = await waitFor(async () => {
    const response = await mainBridge.client.callTool('chrome_page_audit', {
      action: 'frames',
      tabId: auditTabId,
    });
    if (response.isError || !response.json) return null;
    const frames = Array.isArray(response.json.frames) ? response.json.frames : [];
    return frames.some((frame) => frame?.id === 'frame-a') &&
      frames.some((frame) => Number.isInteger(frame?.frameId))
      ? response.json
      : null;
  }, 15_000);
  const frames = framesPayload?.frames ?? [];
  const iframe = frames.find(
    (frame) => frame?.id === 'frame-a' || String(frame?.src ?? '').includes('/audit-frame'),
  );
  check(
    'page_audit frames lists the iframe with a numeric frameId',
    frames.length >= 1 && iframe && Number.isInteger(iframe.frameId),
    {
      count: frames.length,
      frames: frames.map((frame) => ({
        id: frame.id,
        src: frame.src,
        frameId: frame.frameId,
        sameOrigin: frame.sameOrigin,
      })),
    },
  );
  if (!iframe || !Number.isInteger(iframe.frameId)) throw new Error('iframe frameId missing');

  const focusResponse = await mainBridge.client.callTool('chrome_page_audit', {
    action: 'focus',
    tabId: auditTabId,
    frameId: iframe.frameId,
  });
  const focusCandidates = Array.isArray(focusResponse.json?.candidates)
    ? focusResponse.json.candidates
    : [];
  check(
    'page_audit focus audits the iframe returned by frames',
    focusResponse.isError !== true &&
      focusCandidates.some(
        (candidate) =>
          candidate?.selectorPath === '#frame-btn' ||
          /Frame button/i.test(String(candidate?.name ?? '')),
      ),
    {
      frameId: iframe.frameId,
      candidates: focusCandidates.map((candidate) => ({
        selectorPath: candidate.selectorPath,
        name: candidate.name,
        indicator: candidate.indicator,
      })),
      summary: focusResponse.json?.summary,
    },
  );

  const reportJsonResponse = await mainBridge.client.callTool('chrome_page_audit', {
    action: 'report',
    format: 'json',
    tabId: auditTabId,
  });
  const reportJson = reportJsonResponse.json;
  check(
    'page_audit report json returns structured totals and rules',
    reportJsonResponse.isError !== true &&
      reportJson?.success === true &&
      reportJson?.format === 'json' &&
      typeof reportJson?.summary?.total === 'number' &&
      typeof reportJson?.summary?.byImpact === 'object' &&
      Array.isArray(reportJson?.violations),
    {
      engine: reportJson?.engine,
      fallback: reportJson?.fallback,
      summary: reportJson?.summary,
      violations: Array.isArray(reportJson?.violations) ? reportJson.violations.length : null,
    },
  );

  const reportMdResponse = await mainBridge.client.callTool('chrome_page_audit', {
    action: 'report',
    tabId: auditTabId,
  });
  check(
    'page_audit report markdown starts with the QA report heading',
    reportMdResponse.isError !== true && /^# Accessibility QA report/.test(reportMdResponse.text),
    { prefix: reportMdResponse.text.slice(0, 120) },
  );

  // -------------------------------------------------------------------------
  // Phase 2: annotated screenshot
  // -------------------------------------------------------------------------
  const navAnnotate = await mainBridge.client.callTool('chrome_navigate', {
    url: `${fixture.url}/annotate`,
    tabId: auditTabId,
    background: true,
  });
  check('annotate fixture navigates', navAnnotate.isError !== true, {
    text: navAnnotate.text.slice(0, 160),
  });
  await mainBridge.client.callTool('chrome_wait_for', {
    tabId: auditTabId,
    selector: '#b1',
    timeoutMs: 10_000,
  });
  async function readHtml() {
    const response = await mainBridge.client.callTool('chrome_get_web_content', {
      tabId: auditTabId,
      htmlContent: true,
      full: true,
    });
    return (
      response.json?.htmlContent ?? response.json?.content ?? response.json?.text ?? response.text
    );
  }
  const domBefore = await readHtml();
  const shotResponse = await mainBridge.client.callTool('chrome_screenshot', {
    name: 'e2e-annotate',
    tabId: auditTabId,
    annotate: true,
    storeBase64: true,
    savePng: false,
    format: 'png',
  });
  const shotImage = shotResponse.content.find((item) => item?.type === 'image');
  const shotMeta = shotResponse.json ?? {};
  const annotatedItems = Array.isArray(shotMeta.annotations?.items)
    ? shotMeta.annotations.items
    : [];
  const imageBytes = shotImage?.data ? Buffer.from(shotImage.data, 'base64').length : 0;
  check(
    'annotated screenshot returns PNG image and annotation metadata',
    shotResponse.isError !== true &&
      shotImage?.mimeType === 'image/png' &&
      imageBytes > 0 &&
      shotMeta.annotated === true,
    { mimeType: shotImage?.mimeType ?? null, imageBytes, annotated: shotMeta.annotated },
  );
  check(
    'annotation labels are 1..N, bounded to 40, and fit name/selector caps',
    annotatedItems.length > 0 &&
      annotatedItems.length <= 40 &&
      shotMeta.annotations?.count === annotatedItems.length &&
      annotatedItems.every(
        (item, index) =>
          item?.n === index + 1 &&
          String(item?.name ?? '').length <= 80 &&
          String(item?.selectorPath ?? '').length <= 160,
      ),
    {
      count: shotMeta.annotations?.count ?? null,
      items: annotatedItems.length,
      names: annotatedItems.map((item) => item.name),
    },
  );
  check(
    'annotation skips disabled and hidden controls',
    annotatedItems.length > 0 &&
      !annotatedItems.some((item) => /Disabled|Hidden/i.test(String(item?.name ?? ''))),
    { names: annotatedItems.map((item) => item.name) },
  );
  const domAfter = await readHtml();
  check(
    'annotation does not mutate the page DOM',
    typeof domBefore === 'string' && domBefore.length > 100 && domBefore === domAfter,
    {
      beforeLength: typeof domBefore === 'string' ? domBefore.length : null,
      afterLength: typeof domAfter === 'string' ? domAfter.length : null,
    },
  );

  // -------------------------------------------------------------------------
  // Phase 2.5: JS debugger breakpoint / pause / inspect / resume
  // -------------------------------------------------------------------------
  const navDebug = await mainBridge.client.callTool('chrome_navigate', {
    url: `${fixture.url}/debug`,
    tabId: auditTabId,
    background: true,
  });
  await mainBridge.client.callTool('chrome_wait_for', {
    tabId: auditTabId,
    selector: '#debug-btn',
    timeoutMs: 10_000,
  });
  const addBp = await mainBridge.client.callTool('chrome_debugger_breakpoint', {
    action: 'add',
    tabId: auditTabId,
    type: 'script',
    text: 'debug-target.js',
    lineNumber: 1,
  });
  check(
    'debugger breakpoint add resolves a script breakpoint',
    navDebug.isError !== true &&
      addBp.isError !== true &&
      addBp.json?.success === true &&
      Array.isArray(addBp.json?.breakpointIds) &&
      addBp.json.breakpointIds.length === 1 &&
      typeof addBp.json?.breakpointId === 'string',
    { breakpointId: addBp.json?.breakpointId ?? null, text: addBp.text.slice(0, 240) },
  );

  const listedBp = await mainBridge.client.callTool('chrome_debugger_breakpoint', {
    action: 'list',
    tabId: auditTabId,
  });
  check(
    'debugger breakpoint list reports the registered breakpoint',
    listedBp.isError !== true &&
      listedBp.json?.count === 1 &&
      listedBp.json?.breakpoints?.[0]?.type === 'script',
    { count: listedBp.json?.count ?? null },
  );

  const armed = await mainBridge.client.callTool('chrome_javascript', {
    tabId: auditTabId,
    code: "setTimeout(() => { window.__debugResult = window.__debugTarget(41); }, 150); return 'armed';",
  });
  check('debugger trigger script armed', armed.isError !== true, {
    text: armed.text.slice(0, 160),
  });

  const waitPaused = await mainBridge.client.callTool('chrome_debugger_control', {
    action: 'wait',
    tabId: auditTabId,
    timeoutMs: 10_000,
  });
  const pausedTop = waitPaused.json?.topFrame;
  check(
    'debugger wait returns a compact pause snapshot on the breakpoint',
    waitPaused.isError !== true &&
      waitPaused.json?.paused === true &&
      Array.isArray(waitPaused.json?.callFrames) &&
      waitPaused.json.callFrames.length >= 1 &&
      String(pausedTop?.url ?? '').includes('/debug-target.js') &&
      (waitPaused.json?.hitBreakpoints?.length ?? 0) >= 1,
    {
      paused: waitPaused.json?.paused ?? null,
      reason: waitPaused.json?.reason ?? null,
      topFrame: pausedTop
        ? {
            functionName: pausedTop.functionName,
            url: pausedTop.url,
            location: pausedTop.location,
          }
        : null,
      hitBreakpoints: waitPaused.json?.hitBreakpoints?.length ?? 0,
      text: waitPaused.text.slice(0, 260),
    },
  );

  const framesDetail = await mainBridge.client.callTool('chrome_debugger_inspect', {
    action: 'frames',
    tabId: auditTabId,
  });
  check(
    'debugger inspect frames returns detailed call frames',
    framesDetail.isError !== true &&
      framesDetail.json?.frameCount >= 1 &&
      Array.isArray(framesDetail.json?.frames) &&
      String(framesDetail.json.frames[0]?.url ?? '').includes('/debug-target.js') &&
      framesDetail.json.frames[0]?.location?.line >= 1,
    {
      frameCount: framesDetail.json?.frameCount ?? null,
      url: framesDetail.json?.frames?.[0]?.url ?? null,
      text: framesDetail.text.slice(0, 160),
    },
  );

  const evalN = await mainBridge.client.callTool('chrome_debugger_inspect', {
    action: 'evaluate',
    tabId: auditTabId,
    expression: 'n',
    returnByValue: true,
  });
  check(
    'debugger evaluate runs on the paused call frame',
    evalN.isError !== true && evalN.json?.result?.value === 41,
    { result: evalN.json?.result ?? null, text: evalN.text.slice(0, 200) },
  );

  const evalPromise = await mainBridge.client.callTool('chrome_debugger_inspect', {
    action: 'evaluate',
    tabId: auditTabId,
    expression: 'Promise.resolve(41 + 1)',
    awaitPromise: true,
    returnByValue: true,
  });
  check(
    'debugger evaluate awaits a promise on the paused call frame',
    evalPromise.isError !== true && evalPromise.json?.result?.value === 42,
    { result: evalPromise.json?.result ?? null, text: evalPromise.text.slice(0, 200) },
  );

  const scopesDetail = await mainBridge.client.callTool('chrome_debugger_inspect', {
    action: 'scopes',
    tabId: auditTabId,
  });
  const propsDetail = await mainBridge.client.callTool('chrome_debugger_inspect', {
    action: 'scope_props',
    tabId: auditTabId,
    scopeIndex: 0,
    limit: 20,
  });
  check(
    'debugger scopes and scope_props read paused-frame variables',
    scopesDetail.isError !== true &&
      Array.isArray(scopesDetail.json?.scopes) &&
      scopesDetail.json.scopes.some((scope) => scope?.type === 'local') &&
      propsDetail.isError !== true &&
      Array.isArray(propsDetail.json?.properties) &&
      propsDetail.json.properties.some((prop) => prop?.name === 'n' && prop?.value?.value === 41),
    {
      scopeTypes: (scopesDetail.json?.scopes ?? []).map((scope) => scope?.type),
      props: (propsDetail.json?.properties ?? []).map((prop) => prop?.name),
    },
  );

  const gateStartedAt = Date.now();
  const blockedTool = await mainBridge.client.callTool('chrome_javascript', {
    tabId: auditTabId,
    code: 'return 1;',
  });
  check(
    'renderer tools fast-fail with a resume hint while paused',
    blockedTool.isError === true &&
      /paused/i.test(blockedTool.text) &&
      blockedTool.text.includes('页面已暂停，请先 resume') &&
      Date.now() - gateStartedAt < 15_000,
    {
      elapsedMs: Date.now() - gateStartedAt,
      text: blockedTool.text.slice(0, 260),
    },
  );

  const resumeDebug = await mainBridge.client.callTool('chrome_debugger_control', {
    action: 'resume',
    tabId: auditTabId,
  });
  await sleep(300);
  const debugResult = await mainBridge.client.callTool('chrome_javascript', {
    tabId: auditTabId,
    code: 'return String(window.__debugResult);',
  });
  check(
    'debugger resume lets the paused script finish',
    resumeDebug.isError !== true &&
      debugResult.isError !== true &&
      String(debugResult.json?.result) === '83',
    {
      result: debugResult.json?.result ?? null,
      text: debugResult.text.slice(0, 200),
    },
  );

  const stopDebug = await mainBridge.client.callTool('chrome_debugger_control', {
    action: 'stop',
    tabId: auditTabId,
  });
  check(
    'debugger stop clears breakpoints and detaches',
    stopDebug.isError !== true &&
      stopDebug.json?.success === true &&
      stopDebug.json?.clearedBreakpoints >= 1 &&
      stopDebug.json?.detached === true,
    {
      clearedBreakpoints: stopDebug.json?.clearedBreakpoints ?? null,
      detached: stopDebug.json?.detached ?? null,
    },
  );

  // -------------------------------------------------------------------------
  // Phase 3: multi-instance start / isolation / stop cleanup
  // -------------------------------------------------------------------------
  const stopSingle = await mainBridge.client.callTool('chrome_background_browser', {
    action: 'stop',
    all: true,
  });
  check('previous single instance stops', stopSingle.isError !== true, {
    text: stopSingle.text.slice(0, 160),
  });
  await sleep(800);

  const startPair = await mainBridge.client.callTool('chrome_background_browser', {
    action: 'start',
    count: 2,
  });
  const pair = startPair.json?.backgrounds ?? [];
  trackBackgrounds(startPair.json);
  const ids = pair.map((entry) => entry.instanceId);
  const profileDirs = pair.map((entry) => entry.profileDir);
  check(
    'start count=2 returns two distinct connected instances',
    startPair.isError !== true &&
      pair.length === 2 &&
      new Set(ids).size === 2 &&
      ids.every(Boolean) &&
      pair.every((entry) => entry.connected === true),
    {
      ids,
      connected: pair.map((entry) => entry.connected),
      profileDirs,
      lastErrors: pair.map((entry) => entry.lastError),
    },
  );
  if (pair.length !== 2 || !ids[0] || !ids[1])
    throw new Error('failed to start two background instances');
  const [idA, idB] = ids;
  const [dirA, dirB] = profileDirs;

  async function prepareIso(instanceId) {
    const nav = await mainBridge.client.callTool('chrome_navigate', {
      url: `${fixture.url}/iso`,
      instanceId,
      background: true,
    });
    const tabId = nav.json?.tabId;
    if (nav.isError || !Number.isInteger(tabId)) {
      throw new Error(`navigate ${instanceId} failed: ${nav.text.slice(0, 300)}`);
    }
    await mainBridge.client.callTool('chrome_wait_for', {
      tabId,
      instanceId,
      selector: '#iso-btn',
      timeoutMs: 10_000,
    });
    return tabId;
  }

  async function jsEval(instanceId, tabId, code) {
    const response = await mainBridge.client.callTool('chrome_javascript', {
      instanceId,
      tabId,
      code,
    });
    return { isError: response.isError, result: response.json?.result, text: response.text };
  }

  const tabA = await prepareIso(idA);
  const tabB = await prepareIso(idB);
  const setA = await jsEval(
    idA,
    tabA,
    "localStorage.setItem('chrome-mcp-e2e-iso', 'A'); return localStorage.getItem('chrome-mcp-e2e-iso');",
  );
  const setB = await jsEval(
    idB,
    tabB,
    "localStorage.setItem('chrome-mcp-e2e-iso', 'B'); return localStorage.getItem('chrome-mcp-e2e-iso');",
  );
  const readA = await jsEval(idA, tabA, "return localStorage.getItem('chrome-mcp-e2e-iso');");
  const readB = await jsEval(idB, tabB, "return localStorage.getItem('chrome-mcp-e2e-iso');");
  check(
    'two instances keep separate localStorage values',
    !setA.isError &&
      !setB.isError &&
      !readA.isError &&
      !readB.isError &&
      readA.result === 'A' &&
      readB.result === 'B',
    { setA: setA.result, setB: setB.result, readA: readA.result, readB: readB.result },
  );

  const stopA = await mainBridge.client.callTool('chrome_background_browser', {
    action: 'stop',
    id: idA,
  });
  const dirAGone = await waitFor(() => !dirA || !existsSync(dirA), 8000);
  check(
    'stopping instance A removes its temporary profile directory',
    stopA.isError !== true && dirAGone === true,
    { id: idA, dir: dirA ?? null, exists: dirA ? existsSync(dirA) : null },
  );

  const survivor = await jsEval(idB, tabB, "return localStorage.getItem('chrome-mcp-e2e-iso');");
  check(
    'surviving instance B still serves tool calls',
    !survivor.isError && survivor.result === 'B',
    {
      result: survivor.result,
    },
  );

  const stopAll = await mainBridge.client.callTool('chrome_background_browser', {
    action: 'stop',
    all: true,
  });
  const dirsGone = await waitFor(
    () => (!dirA || !existsSync(dirA)) && (!dirB || !existsSync(dirB)),
    8000,
  );
  check(
    'stop all removes every temporary profile directory',
    stopAll.isError !== true && dirsGone === true,
    {
      dirA: dirA ?? null,
      dirB: dirB ?? null,
      existsA: dirA ? existsSync(dirA) : null,
      existsB: dirB ? existsSync(dirB) : null,
    },
  );

  // -------------------------------------------------------------------------
  // Phase 4: fail fast when the unpacked extension path is missing
  // -------------------------------------------------------------------------
  const isolatedBridgeDir = join(tmpRoot, 'isolated-bridge');
  mkdirSync(isolatedBridgeDir, { recursive: true });
  const isolatedBridge = join(isolatedBridgeDir, basename(bridgePath));
  writeFileSync(isolatedBridge, readFileSync(bridgePath));
  const failPort = await freePort();
  failBridge = spawnBridge({
    bundle: isolatedBridge,
    token: randomBytes(16).toString('hex'),
    port: failPort,
    extension: join(tmpRoot, 'missing-extension-dir'),
    cwd: emptyCwd,
  });
  bridges.push(failBridge);
  await failBridge.client.initialize();

  const startedAt = Date.now();
  const failStart = await failBridge.client.callTool(
    'chrome_background_browser',
    { action: 'start', count: 1 },
    30_000,
  );
  const failElapsedMs = Date.now() - startedAt;
  check(
    'background start fails fast when the extension directory is missing',
    failStart.isError === true &&
      /extension|manifest|CHROME_MCP_EXTENSION_PATH/i.test(failStart.text) &&
      failElapsedMs < 20_000,
    { elapsedMs: failElapsedMs, text: failStart.text.slice(0, 320) },
  );

  const failNavStartedAt = Date.now();
  const failNav = await failBridge.client.callTool(
    'chrome_navigate',
    { url: `${fixture.url}/iso`, background: true },
    30_000,
  );
  const failNavElapsedMs = Date.now() - failNavStartedAt;
  check(
    'default routing fails fast instead of hanging when the background browser cannot start',
    failNav.isError === true &&
      /extension|manifest|CHROME_MCP_EXTENSION_PATH|background|not connected/i.test(failNav.text) &&
      failNavElapsedMs < 20_000,
    { elapsedMs: failNavElapsedMs, text: failNav.text.slice(0, 320) },
  );
} catch (error) {
  fatalError = error;
  check('harness completed without an unexpected exception', false, {
    error: String(error?.stack || error),
    mainBridgeStderrTail: mainBridge?.client?.stderr?.slice(-1200) ?? null,
    failBridgeStderrTail: failBridge?.client?.stderr?.slice(-1200) ?? null,
  });
} finally {
  for (const handle of bridges.reverse()) {
    await stopBridge(handle);
  }
  for (const pid of trackedPids) {
    try {
      process.kill(pid, 0);
      process.kill(pid, 'SIGTERM');
      await sleep(200);
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    } catch {
      // already exited
    }
  }
  try {
    fixture.server.close();
  } catch {
    // ignore
  }
  if (KEEP_TMP) {
    console.log(`E2E_TMPDIR=${tmpRoot} kept=true`);
  } else {
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.log(`E2E_CLEANUP_WARN=${String(error)}`);
    }
    console.log(`E2E_TMPDIR=${tmpRoot} removed=${!existsSync(tmpRoot)}`);
  }
}

const failed = results.filter((entry) => !entry.pass);
console.log(
  `E2E SUMMARY total=${results.length} passed=${results.length - failed.length} failed=${failed.length}`,
);
if (failed.length > 0) {
  console.log('E2E_FAILED=' + JSON.stringify(failed.map((entry) => entry.name)));
}
process.exitCode = failed.length > 0 || fatalError ? 1 : 0;
