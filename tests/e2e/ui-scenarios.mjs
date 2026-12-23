#!/usr/bin/env node
/**
 * Real-Chrome UI interaction scenarios for ChromaBridge (complements
 * `browser-smoke.mjs`, which stays focused on audit/screenshot/multi-instance).
 *
 * Covers day-to-day UI tooling against a local fixture page:
 *   - chrome_read_page interactive refs
 *   - chrome_fill_form (text, select, checkbox, textarea) + chrome_click_element
 *   - chrome_keyboard text entry into a focused field
 *   - chrome_emulate viewport override and reset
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
    'E2E UI prerequisites are missing:',
    ...reasons.map((reason) => `  - ${reason}`),
    '',
    'Build the standalone artifacts first: pnpm build:standalone',
    'Install Chromium or set CHROME_MCP_E2E_CHROMIUM=/path/to/chromium (Chrome/Chromium 116+).',
  ].join('\n');
  if (process.env.CHROME_MCP_E2E_REQUIRE === '1') {
    console.error(`E2E UI FAIL: ${detail}`);
    process.exit(1);
  }
  console.log(`E2E UI SKIP: ${detail}`);
  process.exit(0);
}

const chromiumPath = resolveChromium();
const extensionPath = resolveExtensionPath();
const bridgePath = resolveBridgePath();

if (process.env.CHROME_MCP_E2E_SKIP === '1') {
  console.log('E2E UI SKIP: CHROME_MCP_E2E_SKIP=1');
  process.exit(0);
}
const missing = [];
if (!chromiumPath) missing.push('no Chrome/Chromium executable found');
if (!extensionPath) missing.push('unpacked extension build not found');
if (!bridgePath) missing.push('bridge bundle not found');
if (missing.length > 0) skipOrFail(missing);

const UI_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>E2E UI Fixture</title>
<style>body{font:16px system-ui,sans-serif;margin:20px} input,select,textarea,button{display:block;margin:6px 0;min-width:160px;min-height:28px}</style>
</head><body><main>
  <h1>UI fixture</h1>
  <input id="name" type="text" aria-label="Full name" placeholder="Full name">
  <select id="color" aria-label="Color"><option value="Red">Red</option><option value="Blue">Blue</option><option value="Green">Green</option></select>
  <label><input id="agree" type="checkbox"> Accept terms</label>
  <textarea id="notes" aria-label="Notes" placeholder="Notes"></textarea>
  <button id="apply" type="button">Apply</button>
  <button id="key-target" type="button" aria-label="Key target">Key target</button>
  <div id="out" role="status">idle</div>
</main>
<script>
  const $ = (id) => document.getElementById(id);
  $('apply').addEventListener('click', () => {
    $('out').textContent = [$('name').value, $('color').value, $('agree').checked, $('notes').value].join('|');
  });
  $('name').addEventListener('input', () => { $('key-target').setAttribute('data-len', String($('name').value.length)); });
</script>
</body></html>`;

function startFixtureServer() {
  const server = createHttpServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname !== '/ui') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(UI_PAGE);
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
    this.child.stderr?.on('data', (data) => {
      this.stderr += String(data);
      if (this.stderr.length > 40_000) this.stderr = this.stderr.slice(-40_000);
    });
    this.child.on?.('exit', () => {
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`bridge exited while waiting for id=${id}`));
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
      clientInfo: { name: 'chromabridge-e2e-ui', version: '1.0.0' },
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

const tmpRoot = mkdtempSync(join(tmpdir(), 'chrome-mcp-e2e-ui-'));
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

const fixture = await startFixtureServer();
let bridge = null;
let fatalError = null;
try {
  const token = randomBytes(16).toString('hex');
  const port = await freePort();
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
  childEnv.CHROME_MCP_BRIDGE_TOKEN = token;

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
    { cwd: emptyCwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  bridge = { child, client: new McpClient(child) };
  await bridge.client.initialize();

  const start = await bridge.client.callTool('chrome_background_browser', {
    action: 'start',
    count: 1,
  });
  const instanceId = start.json?.backgrounds?.[0]?.instanceId;
  check(
    'background browser starts for UI scenarios',
    start.isError !== true && typeof instanceId === 'string',
    { instanceId, text: start.text.slice(0, 200) },
  );
  if (!instanceId) throw new Error('background browser did not start');

  const nav = await bridge.client.callTool('chrome_navigate', {
    url: `${fixture.url}/ui`,
    instanceId,
    background: true,
  });
  const tabId = nav.json?.tabId;
  check('UI fixture navigates', nav.isError !== true && Number.isInteger(tabId), {
    tabId,
    text: nav.text.slice(0, 200),
  });
  if (!Number.isInteger(tabId)) throw new Error('navigation did not return a tabId');
  await bridge.client.callTool('chrome_wait_for', {
    tabId,
    instanceId,
    selector: '#apply',
    timeoutMs: 10_000,
  });

  const readPage = await bridge.client.callTool('chrome_read_page', {
    tabId,
    instanceId,
    filter: 'interactive',
  });
  check(
    'read_page returns interactive refs for the fixture controls',
    readPage.isError !== true &&
      /Full name/.test(readPage.text) &&
      /Apply/.test(readPage.text) &&
      /\[ref=/.test(readPage.text),
    { text: readPage.text.slice(0, 300) },
  );

  const fill = await bridge.client.callTool('chrome_fill_form', {
    tabId,
    instanceId,
    fields: [
      { selector: '#name', value: 'Ada Lovelace' },
      { selector: '#color', value: 'Blue', action: 'select' },
      { selector: '#agree', value: true, action: 'check' },
      { selector: '#notes', value: 'hello ui' },
    ],
  });
  check('fill_form reports success', fill.isError !== true, { text: fill.text.slice(0, 300) });

  const click = await bridge.client.callTool('chrome_click_element', {
    tabId,
    instanceId,
    label: 'Apply',
    role: 'button',
  });
  const out = await bridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: "return document.getElementById('out').textContent;",
  });
  check(
    'fill_form + click_element updates the page state',
    click.isError !== true && out.json?.result === 'Ada Lovelace|Blue|true|hello ui',
    { clickError: click.isError, output: out.json?.result, clickText: click.text.slice(0, 160) },
  );

  const keys = await bridge.client.callTool('chrome_keyboard', {
    tabId,
    instanceId,
    selector: '#name',
    keys: '!!',
  });
  const afterKeys = await bridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: "return document.getElementById('name').value + '|' + document.getElementById('key-target').getAttribute('data-len');",
  });
  check(
    'keyboard input reaches the focused field',
    keys.isError !== true && afterKeys.json?.result === 'Ada Lovelace!!|14',
    { result: afterKeys.json?.result, text: keys.text.slice(0, 160) },
  );

  const emulate = await bridge.client.callTool('chrome_emulate', {
    tabId,
    instanceId,
    viewport: { width: 420, height: 640 },
  });
  const width = await bridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'return window.innerWidth;',
  });
  const reset = await bridge.client.callTool('chrome_emulate', {
    tabId,
    instanceId,
    reset: true,
  });
  // Clearing device metrics restores the real window on the next layout pass;
  // reload the fixture so innerWidth reflects the un-emulated viewport.
  await bridge.client.callTool('chrome_navigate', {
    url: `${fixture.url}/ui`,
    tabId,
    instanceId,
    refresh: true,
  });
  const widthAfterReset = await bridge.client.callTool('chrome_javascript', {
    tabId,
    instanceId,
    code: 'return window.innerWidth;',
  });
  check(
    'emulate sets the viewport and reset restores it',
    emulate.isError !== true &&
      Number(width.json?.result) === 420 &&
      reset.isError !== true &&
      Number(widthAfterReset.json?.result) !== 420,
    {
      emulatedWidth: width.json?.result,
      resetWidth: widthAfterReset.json?.result,
      errors: [emulate.isError, reset.isError],
    },
  );
} catch (error) {
  fatalError = error;
  check('UI harness completed without an unexpected exception', false, {
    error: String(error?.stack || error),
    stderrTail: bridge?.client?.stderr?.slice(-1200) ?? null,
  });
} finally {
  if (bridge) {
    try {
      await bridge.client.callTool(
        'chrome_background_browser',
        { action: 'stop', all: true },
        15_000,
      );
    } catch {
      // ignore
    }
    try {
      bridge.child.stdin.end();
      bridge.child.kill('SIGTERM');
    } catch {
      // ignore
    }
    await waitFor(() => bridge.child.exitCode !== null || bridge.child.signalCode !== null, 5000);
  }
  try {
    fixture.server.close();
  } catch {
    // ignore
  }
  if (KEEP_TMP) {
    console.log(`E2E_UI_TMPDIR=${tmpRoot} kept=true`);
  } else {
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.log(`E2E_UI_CLEANUP_WARN=${String(error)}`);
    }
    console.log(`E2E_UI_TMPDIR=${tmpRoot} removed=${!existsSync(tmpRoot)}`);
  }
}

const failed = results.filter((entry) => !entry.pass);
console.log(
  `E2E UI SUMMARY total=${results.length} passed=${results.length - failed.length} failed=${failed.length}`,
);
if (failed.length > 0) console.log('E2E_UI_FAILED=' + JSON.stringify(failed.map((e) => e.name)));
process.exitCode = failed.length > 0 || fatalError ? 1 : 0;
