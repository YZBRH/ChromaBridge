import { describe, expect, test } from '@jest/globals';
import { createHubProof } from '../bridge-auth';
import {
  candidateBrowserPaths,
  classifyBrowser,
  createDoctorReport,
  formatDoctorReport,
  parseVersionOutput,
  probeExtensionOnline,
  readBrowserVersion,
} from './doctor';

const chromiumPath = '/usr/bin/chromium';
const chromePath = '/usr/bin/google-chrome-stable';

describe('bridge doctor browser detection', () => {
  test('parses version strings from --version output', () => {
    expect(parseVersionOutput('Chromium 141.0.7390.54 built on Ubuntu')).toBe('141.0.7390.54');
    expect(parseVersionOutput('Google Chrome 130.0.6723.0')).toBe('130.0.6723.0');
    expect(parseVersionOutput('no version here')).toBeNull();
    expect(parseVersionOutput(null)).toBeNull();
  });

  test('version probes strip CHROME_MCP_* (including the pairing token) from env', () => {
    let seenEnv: NodeJS.ProcessEnv | undefined;
    const fakeSpawn = ((_file: string, _args: string[], options: any) => {
      seenEnv = options.env;
      return { stdout: 'Chromium 141.0.7390.54', stderr: '' };
    }) as any;

    expect(
      readBrowserVersion('/usr/bin/chromium', {
        spawnSync: fakeSpawn,
        env: {
          PATH: '/usr/bin',
          CHROME_MCP_BRIDGE_TOKEN: 'secret-token',
          CHROME_MCP_BROWSER_PATH: '/custom/chrome',
        },
      }),
    ).toBe('141.0.7390.54');
    expect(seenEnv?.PATH).toBe('/usr/bin');
    expect(seenEnv?.CHROME_MCP_BRIDGE_TOKEN).toBeUndefined();
    expect(seenEnv?.CHROME_MCP_BROWSER_PATH).toBeUndefined();
  });

  test('classifies Chromium, branded Chrome, Edge and Chrome for Testing', () => {
    expect(classifyBrowser('/usr/bin/chromium')).toBe('chromium');
    expect(classifyBrowser('/usr/bin/google-chrome-stable')).toBe('chrome');
    expect(classifyBrowser('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')).toBe(
      'chrome',
    );
    expect(classifyBrowser('/usr/bin/microsoft-edge')).toBe('edge');
    expect(
      classifyBrowser('/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome'),
    ).toBe('chrome-for-testing');
    expect(classifyBrowser('/opt/custom-browser')).toBe('unknown');
  });

  test('candidate list puts CHROME_MCP_BROWSER_PATH first and includes platform paths', () => {
    const linux = candidateBrowserPaths('linux', {
      CHROME_MCP_BROWSER_PATH: '/custom/chrome',
      PATH: '/usr/local/bin:/usr/bin',
    });
    expect(linux[0]).toEqual({ path: '/custom/chrome', source: 'env' });
    expect(
      linux.some((entry) => entry.path === '/usr/bin/chromium' && entry.source === 'known'),
    ).toBe(true);
    expect(
      linux.some((entry) => entry.path === '/usr/local/bin/chromium' && entry.source === 'path'),
    ).toBe(true);

    const win = candidateBrowserPaths('win32', {
      PROGRAMFILES: 'C:\\PF',
      'PROGRAMFILES(X86)': 'C:\\PF86',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
      PATH: 'C:\\Tools',
    });
    expect(
      win.some((entry) => entry.path.includes('Microsoft') && entry.path.includes('msedge.exe')),
    ).toBe(true);
    expect(win.some((entry) => entry.path.toLowerCase() === 'c:\\tools\\chrome.exe')).toBe(true);
  });

  test('selects the first existing browser and reports its version', () => {
    const existing = new Set([chromiumPath, chromePath]);
    const report = createDoctorReport({
      platform: 'linux',
      env: { PATH: '' },
      nodeVersion: 'v22.20.0',
      exists: (filePath) => existing.has(filePath),
      isExecutable: () => true,
      readVersion: (filePath) =>
        filePath === chromiumPath ? 'Chromium 141.0.7390.54' : 'Google Chrome 141.0.7390.54',
    });

    expect(report.selected?.path).toBe(chromiumPath);
    expect(report.selected?.brand).toBe('chromium');
    expect(report.selected?.version).toBe('141.0.7390.54');
    expect(report.browsers.map((browser) => browser.path)).toEqual([chromiumPath, chromePath]);
    expect(report.warnings).toEqual([]);
    expect(report.recommendations.some((item) => item.includes('Chrome for Testing'))).toBe(false);
    const text = formatDoctorReport(report);
    expect(text).toContain('ChromaBridge doctor');
    expect(text).toContain(
      'Selected background browser: /usr/bin/chromium (chromium 141.0.7390.54)',
    );
  });

  test('warns about branded Chrome and guides to Chrome for Testing', () => {
    const report = createDoctorReport({
      platform: 'linux',
      env: { PATH: '' },
      exists: (filePath) => filePath === chromePath,
      isExecutable: () => true,
      readVersion: () => 'Google Chrome 141.0.7390.54',
    });

    expect(report.selected?.brand).toBe('chrome');
    expect(report.selected?.branded).toBe(true);
    expect(report.warnings.some((warning) => /branded Chrome/i.test(warning))).toBe(true);
    const guidance = report.recommendations.join('\n');
    expect(guidance).toContain('@puppeteer/browsers install chrome@stable');
    expect(guidance).toContain('CHROME_MCP_BROWSER_PATH');
    expect(guidance).toContain('--no-background');
    expect(formatDoctorReport(report)).toContain('may ignore --load-extension');
  });

  test('warns when CHROME_MCP_BROWSER_PATH is missing or no browser is found', () => {
    const report = createDoctorReport({
      platform: 'linux',
      env: { CHROME_MCP_BROWSER_PATH: '/missing/chrome', PATH: '' },
      exists: () => false,
    });

    expect(report.selected).toBeNull();
    expect(
      report.warnings.some((warning) => warning.includes('missing file: /missing/chrome')),
    ).toBe(true);
    expect(
      report.warnings.some((warning) => /No Chrome\/Chromium\/Edge executable found/.test(warning)),
    ).toBe(true);
    expect(report.recommendations.some((item) => item.includes('CHROME_MCP_BROWSER_PATH'))).toBe(
      true,
    );
  });

  test('warns when the selected browser is older than Chrome 116', () => {
    const report = createDoctorReport({
      platform: 'linux',
      env: { PATH: '' },
      exists: (filePath) => filePath === chromiumPath,
      isExecutable: () => true,
      readVersion: () => 'Chromium 100.0.4896.60',
    });
    expect(report.warnings.some((warning) => /requires Chrome\/Chromium 116\+/.test(warning))).toBe(
      true,
    );
  });

  test('skips and warns when CHROME_MCP_BROWSER_PATH exists but is not executable', () => {
    const report = createDoctorReport({
      platform: 'linux',
      env: { CHROME_MCP_BROWSER_PATH: '/opt/not-exec/chrome', PATH: '' },
      exists: (filePath) => filePath === '/opt/not-exec/chrome',
      isExecutable: () => false,
      readVersion: () => 'Chromium 141.0.7390.54',
    });

    expect(report.selected).toBeNull();
    expect(report.browsers).toEqual([]);
    expect(
      report.warnings.some((warning) =>
        warning.includes('CHROME_MCP_BROWSER_PATH is not executable: /opt/not-exec/chrome'),
      ),
    ).toBe(true);
  });

  test('skips and warns when a known browser path is not executable, selecting the next one', () => {
    const report = createDoctorReport({
      platform: 'linux',
      env: { PATH: '' },
      exists: (filePath) => filePath === chromiumPath || filePath === chromePath,
      isExecutable: (filePath) => filePath === chromePath,
      readVersion: () => 'Google Chrome 141.0.7390.54',
    });

    expect(report.selected?.path).toBe(chromePath);
    expect(report.browsers.map((browser) => browser.path)).toEqual([chromePath]);
    expect(
      report.warnings.some((warning) =>
        warning.includes(`Browser candidate is not executable: ${chromiumPath}`),
      ),
    ).toBe(true);
  });

  test('dedupes candidates that resolve to the same file across /bin and /usr/bin', () => {
    const report = createDoctorReport({
      platform: 'linux',
      env: { PATH: '/bin:/usr/bin' },
      exists: (filePath) => filePath.endsWith('/chromium'),
      isExecutable: () => true,
      realpath: (filePath) => (filePath.endsWith('/chromium') ? chromiumPath : filePath),
      readVersion: () => 'Chromium 141.0.7390.54',
    });

    expect(report.browsers.map((browser) => browser.path)).toEqual([chromiumPath]);
    expect(report.selected?.path).toBe(chromiumPath);
  });
});

describe('doctor extension connectivity probe', () => {
  const TEST_TOKEN = 'a'.repeat(32);

  function fakeResponse(status: number, body: unknown, url = '') {
    return {
      ok: status >= 200 && status < 300,
      status,
      url,
      json: async () => body,
    } as any;
  }

  function hubFetch(
    onAsk: (url: string, init: any) => any,
    onPing?: (url: URL) => any,
  ): { fetchImpl: typeof fetch; calls: Array<{ url: string; init: any }> } {
    const calls: Array<{ url: string; init: any }> = [];
    const fetchImpl = (async (rawUrl: any, init: any) => {
      const requestUrl = new URL(String(rawUrl));
      calls.push({ url: String(rawUrl), init });
      if (requestUrl.pathname === '/ping') {
        if (onPing) {
          const pingResponse = onPing(requestUrl);
          if (pingResponse && !pingResponse.url) pingResponse.url = String(rawUrl);
          return pingResponse;
        }
        const nonce = requestUrl.searchParams.get('nonce') ?? '';
        return fakeResponse(
          200,
          { message: 'pong', proof: createHubProof(TEST_TOKEN, nonce) },
          String(rawUrl),
        );
      }
      const response = await onAsk(requestUrl.toString(), init);
      if (response && !response.url) response.url = String(rawUrl);
      return response;
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }

  test('reports online when the hub says the extension answered', async () => {
    const { fetchImpl, calls } = hubFetch(() => fakeResponse(200, { status: 'success', data: {} }));
    const result = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl,
    });
    expect(result.status).toBe('online');
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toMatch(/^http:\/\/127\.0\.0\.1:12307\/ping\?nonce=/);
    expect(calls[0].init.headers).toBeUndefined();
    expect(calls[0].init.redirect).toBe('manual');
    expect(calls[1].url).toBe('http://127.0.0.1:12307/ask-extension');
    expect(calls[1].init.headers.Authorization).toBe(`Bearer ${TEST_TOKEN}`);
    expect(calls[1].init.redirect).toBe('manual');
  });

  test('never sends the bearer token to a process that cannot prove hub identity', async () => {
    const { fetchImpl, calls } = hubFetch(
      () => fakeResponse(200, { status: 'success', data: {} }),
      () => fakeResponse(200, { message: 'pong', proof: 'deadbeefdeadbeefdeadbeefdeadbeef' }),
    );
    const result = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl,
    });
    expect(result.status).toBe('hub_unreachable');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/ping');
    expect(calls[0].init.headers).toBeUndefined();
  });

  test('rejects redirects and final-URL deviations on both probe requests', async () => {
    const pingRedirect = hubFetch(
      () => fakeResponse(200, { status: 'success', data: {} }),
      (url) => fakeResponse(302, {}, String(url)),
    );
    const redirectedPing = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: pingRedirect.fetchImpl,
    });
    expect(redirectedPing.status).toBe('hub_unreachable');
    expect(redirectedPing.detail).toMatch(/redirect/i);
    expect(pingRedirect.calls).toHaveLength(1);
    expect(pingRedirect.calls[0].init.redirect).toBe('manual');

    const pingMoved = hubFetch(
      () => fakeResponse(200, { status: 'success', data: {} }),
      (url) =>
        fakeResponse(
          200,
          {
            message: 'pong',
            proof: createHubProof(TEST_TOKEN, url.searchParams.get('nonce') ?? ''),
          },
          'http://127.0.0.1:9/elsewhere',
        ),
    );
    const movedPing = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: pingMoved.fetchImpl,
    });
    expect(movedPing.status).toBe('hub_unreachable');
    expect(movedPing.detail).toMatch(/final URL/i);
    expect(pingMoved.calls).toHaveLength(1);

    const askRedirect = hubFetch(() => fakeResponse(302, {}));
    const redirectedAsk = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: askRedirect.fetchImpl,
    });
    expect(redirectedAsk.status).toBe('error');
    expect(redirectedAsk.detail).toMatch(/redirect/i);
    expect(askRedirect.calls).toHaveLength(2);

    const askMoved = hubFetch(() =>
      fakeResponse(200, { status: 'success', data: {} }, 'https://evil.example/ask-extension'),
    );
    const movedAsk = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: askMoved.fetchImpl,
    });
    expect(movedAsk.status).toBe('error');
    expect(movedAsk.detail).toMatch(/final URL/i);
  });

  test('reports offline on gateway timeout and auth errors on 401', async () => {
    const timeout = hubFetch(() => fakeResponse(504, { status: 'error' }));
    const timeoutResult = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: timeout.fetchImpl,
    });
    expect(timeoutResult.status).toBe('offline');
    expect(timeoutResult.detail).toMatch(/extension did not answer/i);

    const unauthorized = hubFetch(() => fakeResponse(401, { error: 'bad token' }));
    const authResult = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: unauthorized.fetchImpl,
    });
    expect(authResult.status).toBe('auth_error');
  });

  test('reports hub_unreachable when nothing listens and formats the extension line', async () => {
    const result = await probeExtensionOnline({
      port: 12307,
      token: TEST_TOKEN,
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    expect(result.status).toBe('hub_unreachable');
    expect(result.detail).toContain('No bridge hub responded');

    const text = formatDoctorReport({
      platform: 'linux',
      nodeVersion: 'v22.20.0',
      browsers: [],
      selected: null,
      warnings: [],
      recommendations: [],
      extension: result,
    });
    expect(text).toContain('Extension: hub_unreachable - No bridge hub responded');
  });
});
