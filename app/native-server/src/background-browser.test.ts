import { describe, expect, jest, test } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import {
  BackgroundBrowser,
  PipeCdpClient,
  buildBackgroundBrowserArgs,
  buildBackgroundBrowserEnv,
  buildClearBackgroundFlagExpression,
  drainPipeMessages,
  isManagedTemporaryProfileDir,
  managedInstancesRoot,
  normalizeBackgroundMode,
  normalizeProfileName,
  removeManagedTemporaryProfileDir,
  resolveBackgroundHeadless,
  resolveBackgroundIdleMs,
  resolveBackgroundProfileDir,
  resolveManagedProfileDir,
  resolveNamedProfileDir,
  resolveNoSandboxPolicy,
  shouldRemoveBackgroundProfile,
} from './background-browser';

describe('background browser modes', () => {
  test('unknown mode values fall back to private', () => {
    expect(normalizeBackgroundMode('regular')).toBe('regular');
    expect(normalizeBackgroundMode('private')).toBe('private');
    expect(normalizeBackgroundMode(undefined)).toBe('private');
    expect(normalizeBackgroundMode('nope')).toBe('private');
  });

  test('private mode uses the temporary profile unless one is configured', () => {
    expect(resolveBackgroundProfileDir('private', {})).toBe(
      join(tmpdir(), 'chrome-mcp-plus', 'background-profile'),
    );
    expect(resolveBackgroundProfileDir('private', { profileDir: '/tmp/custom' })).toBe(
      '/tmp/custom',
    );
    // The regular profile setting must not leak into private mode.
    expect(resolveBackgroundProfileDir('private', { regularProfileDir: '/tmp/regular' })).toBe(
      join(tmpdir(), 'chrome-mcp-plus', 'background-profile'),
    );
  });

  test('regular mode uses a persistent profile under the config dir', () => {
    expect(resolveBackgroundProfileDir('regular', {})).toBe(
      join(homedir(), '.config', 'chrome-mcp-plus', 'regular-profile'),
    );
    expect(resolveBackgroundProfileDir('regular', { regularProfileDir: '/data/regular' })).toBe(
      '/data/regular',
    );
  });

  test('private is headless by default, regular is visible', () => {
    expect(resolveBackgroundHeadless('private', {})).toBe(true);
    expect(resolveBackgroundHeadless('regular', {})).toBe(false);
  });

  test('explicit headless option and per-start override win', () => {
    expect(resolveBackgroundHeadless('regular', { headless: true })).toBe(true);
    expect(resolveBackgroundHeadless('private', { headless: false })).toBe(false);
    expect(resolveBackgroundHeadless('regular', {}, true)).toBe(true);
    expect(resolveBackgroundHeadless('private', {}, false)).toBe(false);
  });

  test('idle timeout: 10 min for private, never for regular, explicit wins', () => {
    expect(resolveBackgroundIdleMs('private', {})).toBe(10 * 60_000);
    expect(resolveBackgroundIdleMs('regular', {})).toBe(0);
    expect(resolveBackgroundIdleMs('private', { idleTimeoutMs: 0 })).toBe(0);
    expect(resolveBackgroundIdleMs('regular', { idleTimeoutMs: 60_000 })).toBe(60_000);
  });

  test('named profiles are validated and stored under the config dir', () => {
    expect(normalizeProfileName(undefined)).toBeNull();
    expect(normalizeProfileName('')).toBeNull();
    expect(normalizeProfileName(' work-1.a_b ')).toBe('work-1.a_b');
    expect(() => normalizeProfileName('bad/name')).toThrow(/Invalid profile name/);
    expect(() => normalizeProfileName('x'.repeat(33))).toThrow(/Invalid profile name/);
    expect(resolveNamedProfileDir('work')).toBe(
      join(homedir(), '.config', 'chrome-mcp-plus', 'profiles', 'work'),
    );
  });

  test('profile names may not be all dots or end with a dot', () => {
    expect(() => normalizeProfileName('.')).toThrow(/all dots or end with a dot/);
    expect(() => normalizeProfileName('..')).toThrow(/all dots or end with a dot/);
    expect(() => normalizeProfileName('...')).toThrow(/all dots or end with a dot/);
    expect(() => normalizeProfileName('work.')).toThrow(/all dots or end with a dot/);
    // The directory resolver refuses to escape even if validation is bypassed.
    expect(() => resolveNamedProfileDir('..')).toThrow(/outside the profiles directory/);
    expect(() => resolveNamedProfileDir('../escape')).toThrow(/outside the profiles directory/);
    expect(() => resolveNamedProfileDir('a/../../b')).toThrow(/outside the profiles directory/);
    expect(resolveNamedProfileDir('work.1')).toBe(
      join(homedir(), '.config', 'chrome-mcp-plus', 'profiles', 'work.1'),
    );
  });
});

describe('managed instance profiles', () => {
  test('named profiles resolve under the config dir', () => {
    expect(resolveManagedProfileDir({ instanceId: 'abc', profile: 'work' })).toBe(
      resolveNamedProfileDir('work'),
    );
    // A named profile wins over retainProfile.
    expect(
      resolveManagedProfileDir({ instanceId: 'abc', profile: 'work', retainProfile: true }),
    ).toBe(resolveNamedProfileDir('work'));
  });

  test('retained unnamed profiles get a stable instance-<id8> name', () => {
    expect(resolveManagedProfileDir({ instanceId: '12345678-90ab', retainProfile: true })).toBe(
      join(homedir(), '.config', 'chrome-mcp-plus', 'profiles', 'instance-12345678'),
    );
  });

  test('temporary profiles live under the managed instances root', () => {
    expect(resolveManagedProfileDir({ instanceId: 'inst-1' })).toBe(
      join(managedInstancesRoot(), 'inst-1'),
    );
  });

  test('unsafe ids stay inside the instances root', () => {
    const dir = resolveManagedProfileDir({ instanceId: '../../etc/passwd' });
    expect(isManagedTemporaryProfileDir(dir)).toBe(true);
    expect(dir.startsWith(managedInstancesRoot() + '/')).toBe(true);
    expect(dir).not.toContain('/../');
  });

  test('only children of the instances root are managed-temporary', () => {
    const root = managedInstancesRoot();
    expect(isManagedTemporaryProfileDir(join(root, 'one'))).toBe(true);
    expect(isManagedTemporaryProfileDir(join(root, 'a', 'b'))).toBe(true);
    expect(isManagedTemporaryProfileDir(root)).toBe(false);
    expect(isManagedTemporaryProfileDir(join(root, '..', 'background-profile'))).toBe(false);
    expect(isManagedTemporaryProfileDir(join(homedir(), '.config', 'chrome-mcp-plus'))).toBe(false);
    expect(isManagedTemporaryProfileDir('/tmp/custom')).toBe(false);
    expect(isManagedTemporaryProfileDir(null)).toBe(false);
  });

  test('cleanup decision guards named, retained, and user dirs', () => {
    const temp = join(managedInstancesRoot(), 'abc');
    expect(shouldRemoveBackgroundProfile({ profileDir: temp, profileName: null })).toBe(true);
    expect(
      shouldRemoveBackgroundProfile({ profileDir: temp, profileName: null, retainProfile: true }),
    ).toBe(false);
    expect(shouldRemoveBackgroundProfile({ profileDir: temp, profileName: 'work' })).toBe(false);
    expect(
      shouldRemoveBackgroundProfile({
        profileDir: join(homedir(), '.config', 'chrome-mcp-plus', 'regular-profile'),
        profileName: null,
      }),
    ).toBe(false);
    expect(shouldRemoveBackgroundProfile({ profileDir: '/tmp/custom', profileName: null })).toBe(
      false,
    );
    expect(shouldRemoveBackgroundProfile({ profileDir: null, profileName: null })).toBe(false);
  });

  test('removing a temporary profile deletes only managed dirs', () => {
    const root = join(tmpdir(), 'chrome-mcp-plus-test-root');
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    const outside = join(tmpdir(), 'chrome-mcp-plus-test-outside');
    rmSync(outside, { recursive: true, force: true });
    mkdirSync(outside, { recursive: true });
    try {
      const managed = mkdtempSync(join(root, 'inst-'));
      writeFileSync(join(managed, 'marker.txt'), 'x');
      expect(removeManagedTemporaryProfileDir(managed, root)).toBe(true);
      expect(existsSync(managed)).toBe(false);

      // A directory outside the managed root is never deleted.
      expect(removeManagedTemporaryProfileDir(outside, root)).toBe(false);
      expect(existsSync(outside)).toBe(true);

      // The root itself is never deleted.
      expect(removeManagedTemporaryProfileDir(root, root)).toBe(false);
      expect(existsSync(root)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('background browser DevTools transport', () => {
  test('launch args use the DevTools pipe, never a TCP port', () => {
    const args = buildBackgroundBrowserArgs({
      extensionPath: '/opt/ext',
      profileDir: '/tmp/profile',
      headless: true,
    });

    expect(args).toContain('--remote-debugging-pipe');
    expect(args.some((arg) => arg.startsWith('--remote-debugging-port'))).toBe(false);
    expect(args.some((arg) => arg.startsWith('--remote-debugging-address'))).toBe(false);
    expect(args).toContain('--user-data-dir=/tmp/profile');
    expect(args).toContain('--load-extension=/opt/ext');
    expect(args).toContain('--disable-extensions-except=/opt/ext');
    expect(args).toContain('--headless=new');
    expect(args[args.length - 1]).toBe('about:blank');
  });

  test('headless and --no-sandbox stay opt-in', () => {
    const plain = buildBackgroundBrowserArgs({
      extensionPath: '/opt/ext',
      profileDir: '/tmp/profile',
      headless: false,
    });
    expect(plain).not.toContain('--headless=new');
    expect(plain).not.toContain('--no-sandbox');

    const hardened = buildBackgroundBrowserArgs({
      extensionPath: '/opt/ext',
      profileDir: '/tmp/profile',
      headless: true,
      noSandbox: true,
    });
    expect(hardened).toContain('--headless=new');
    expect(hardened).toContain('--no-sandbox');
  });

  test('NUL-delimited pipe framing handles partial and multiple messages', () => {
    expect(drainPipeMessages('{"id":1}\0{"id":2}\0partial')).toEqual({
      messages: ['{"id":1}', '{"id":2}'],
      remainder: 'partial',
    });
    expect(drainPipeMessages('')).toEqual({ messages: [], remainder: '' });
    expect(drainPipeMessages('no terminator')).toEqual({
      messages: [],
      remainder: 'no terminator',
    });
  });

  test('PipeCdpClient writes NUL-framed requests and resolves replies', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    let written = '';
    toBrowser.on('data', (chunk) => {
      written += chunk.toString();
    });

    const client = new PipeCdpClient(toBrowser, fromBrowser);
    try {
      const pending = client.send('Browser.getVersion');
      await new Promise((resolve) => setImmediate(resolve));
      expect(written).toBe('{"id":1,"method":"Browser.getVersion","params":{}}\0');

      fromBrowser.write('{"id":1,"result":{"product":"Chrome"}}\0');
      await expect(pending).resolves.toEqual({ product: 'Chrome' });
    } finally {
      client.close();
    }
  });

  test('PipeCdpClient survives a UTF-8 sequence split across chunks', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const client = new PipeCdpClient(toBrowser, fromBrowser);
    try {
      const pending = client.send('Runtime.evaluate');
      const frame = Buffer.from('{"id":1,"result":{"text":"你好"}}\0', 'utf8');
      const splitAt = frame.indexOf(Buffer.from('你')) + 1; // inside the char
      fromBrowser.write(frame.subarray(0, splitAt));
      await new Promise((resolve) => setImmediate(resolve));
      fromBrowser.write(frame.subarray(splitAt));
      await expect(pending).resolves.toEqual({ text: '你好' });
    } finally {
      client.close();
    }
  });

  test('PipeCdpClient rejects pending calls when the pipe closes', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const client = new PipeCdpClient(toBrowser, fromBrowser);

    const pending = client.send('Never.replies');
    client.close();
    await expect(pending).rejects.toThrow(/closed/);
    await expect(client.send('After.close')).rejects.toThrow(/closed/);
  });

  test('PipeCdpClient handles EPIPE on the writable side without an uncaught error', async () => {
    const failing = new Writable({
      write(_chunk, _encoding, callback) {
        const error = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
        callback(error);
      },
    });
    const fromBrowser = new PassThrough();
    const client = new PipeCdpClient(failing, fromBrowser);

    await expect(client.send('Browser.getVersion')).rejects.toThrow(/EPIPE|closed/);
    expect(client.isClosed).toBe(true);
    await expect(client.send('After.epipe')).rejects.toThrow(/closed/);
    client.close(); // idempotent cleanup
  });

  test('PipeCdpClient marks itself closed when the readable side closes', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    const client = new PipeCdpClient(toBrowser, fromBrowser);

    const pending = client.send('Never.replies');
    const rejection = expect(pending).rejects.toThrow(/closed/);
    fromBrowser.destroy();
    await new Promise((resolve) => setImmediate(resolve));
    expect(client.isClosed).toBe(true);
    await rejection;
    await expect(client.send('After.close')).rejects.toThrow(/closed/);
    client.close();
  });

  test('PipeCdpClient refuses writes when the writable stream already ended', async () => {
    const toBrowser = new PassThrough();
    const fromBrowser = new PassThrough();
    toBrowser.end();
    const client = new PipeCdpClient(toBrowser, fromBrowser);
    await expect(client.send('After.ended')).rejects.toThrow(/closed/);
    client.close();
  });
});

describe('retained profile stop clears the background flag', () => {
  test('clear expression sets browserInstanceBackground false', () => {
    const expression = buildClearBackgroundFlagExpression();
    expect(expression).toContain('chrome.storage.local.set');
    expect(expression).toContain('browserInstanceBackground: false');
  });

  test('evaluates the clear expression in the extension page', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    const evaluated: string[] = [];
    const client = {
      async send(method: string, params: any) {
        if (method === 'Target.getTargets') {
          return {
            targetInfos: [
              {
                targetId: 'ext-page',
                type: 'page',
                url: 'chrome-extension://cdkefhjjhbjddbbgginjcefgiamkkghp/popup.html',
              },
            ],
          };
        }
        if (method === 'Target.attachToTarget') return { sessionId: 'session-1' };
        if (method === 'Runtime.evaluate') {
          evaluated.push(params.expression);
          return { result: { value: true } };
        }
        return {};
      },
    };
    (browser as any).pipe = client;
    await (browser as any).clearBackgroundFlagBestEffort();

    expect(evaluated).toHaveLength(1);
    expect(evaluated[0]).toContain('browserInstanceBackground');
  });

  test('clears the flag through a service_worker after bootstrap closes pages', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    const evaluated: string[] = [];
    const client = {
      async send(method: string, params: any) {
        if (method === 'Target.getTargets') {
          return {
            targetInfos: [
              {
                targetId: 'ext-worker',
                type: 'service_worker',
                url: 'chrome-extension://cdkefhjjhbjddbbgginjcefgiamkkghp/background.js',
              },
            ],
          };
        }
        if (method === 'Target.attachToTarget') return { sessionId: 'session-w' };
        if (method === 'Runtime.evaluate') {
          evaluated.push(params.expression);
          return { result: { value: true } };
        }
        return {};
      },
    };
    (browser as any).pipe = client;
    await (browser as any).clearBackgroundFlagBestEffort();

    expect(evaluated).toHaveLength(1);
    expect(evaluated[0]).toContain('browserInstanceBackground');
  });

  test('creates and closes a temporary popup when no extension target exists', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    const created: string[] = [];
    const closed: string[] = [];
    const evaluated: string[] = [];
    const client = {
      async send(method: string, params: any) {
        if (method === 'Target.getTargets') return { targetInfos: [] };
        if (method === 'Target.createTarget') {
          created.push(params.url);
          return { targetId: 'temp-popup' };
        }
        if (method === 'Target.closeTarget') {
          closed.push(params.targetId);
          return {};
        }
        if (method === 'Target.attachToTarget') return { sessionId: 'session-temp' };
        if (method === 'Runtime.evaluate') {
          evaluated.push(params.expression);
          return { result: { value: true } };
        }
        return {};
      },
    };
    (browser as any).pipe = client;
    await (browser as any).clearBackgroundFlagBestEffort();

    expect(created).toHaveLength(1);
    expect(created[0]).toContain('popup.html');
    expect(evaluated).toHaveLength(1);
    expect(closed).toEqual(['temp-popup']);
  });

  test('stop stays bounded when Target.getTargets never resolves', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    (browser as any).pipe = {
      async send() {
        return new Promise(() => {
          // Never resolves: simulates a wedged DevTools pipe.
        });
      },
    };
    const started = Date.now();
    await browser.stop('manual');
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(1500);
  });

  test('a transient stop still clears the flag for a retained profile', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    let targetCalls = 0;
    (browser as any).pipe = {
      async send(method: string) {
        if (method === 'Target.getTargets') {
          targetCalls += 1;
          return { targetInfos: [] };
        }
        if (method === 'Target.createTarget') return { targetId: 'temp' };
        if (method === 'Target.attachToTarget') return { sessionId: 's' };
        if (method === 'Runtime.evaluate') return { result: { value: true } };
        return {};
      },
    };
    await browser.stop('start_failed');
    expect(targetCalls).toBeGreaterThan(0);
  });

  test('waitForPipeReady fails fast when the pipe was replaced', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      log: () => {},
    });
    (browser as any).pipe = null;
    const staleClient = {
      get isClosed() {
        return false;
      },
      send: () => new Promise(() => {}),
    };
    const started = Date.now();
    await expect((browser as any).waitForPipeReady(staleClient, 20_000)).rejects.toThrow(
      /closed or replaced/,
    );
    expect(Date.now() - started).toBeLessThan(500);
  });

  test('legacy profile paths are selected by mode and retained', () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      instanceId: 'legacy-managed',
      legacyProfileDir: '/legacy/private',
      legacyRegularProfileDir: '/legacy/regular',
      log: () => {},
    });
    expect((browser as any).legacyProfileDirForMode()).toBe('/legacy/private');
    (browser as any).currentMode = 'regular';
    expect((browser as any).legacyProfileDirForMode()).toBe('/legacy/regular');
    (browser as any).legacyProfileActive = true;
    expect(browser.status().profileRetained).toBe(true);
  });

  test('dispose does not sleep for a retained profile', () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    (browser as any).profileDir = join(
      homedir(),
      '.config',
      'chrome-mcp-plus',
      'profiles',
      'instance-retained',
    );
    const started = Date.now();
    browser.dispose();
    expect(Date.now() - started).toBeLessThan(100);
  });

  test('stopping a retained profile with no live process resolves', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      hasBackgroundInstance: () => false,
      retainProfile: true,
      log: () => {},
    });
    await expect(browser.stop('manual')).resolves.toBeUndefined();
    expect(browser.status().running).toBe(false);
    expect(browser.status().profileRetained).toBe(true);
  });

  test('stopping a temporary profile with no live process resolves', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      instanceId: 'temp-1',
      hasBackgroundInstance: () => false,
      log: () => {},
    });
    await expect(browser.stop('manual')).resolves.toBeUndefined();
    expect(browser.status().profileRetained).toBe(false);
  });
});

describe('background browser stopping lifecycle', () => {
  class FakeChild extends EventEmitter {
    pid = 424242;
    exitCode: number | null = null;
    signalCode: NodeJS.Signals | null = null;
    signals: string[] = [];
    kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
      this.signals.push(signal);
      return true;
    }
    finish(code = 0): void {
      this.exitCode = code;
      this.emit('exit', code, null);
    }
  }

  test('stop enters stopping, keeps pid until exit, and is idempotent', async () => {
    const browser = new BackgroundBrowser({
      enabled: true,
      bridgePort: 12307,
      token: 'test-token',
      instanceId: 'stop-managed-1',
      hasBackgroundInstance: () => true,
      log: () => {},
    });
    const child = new FakeChild();
    (browser as any).child = child;
    (browser as any).state = 'running';

    const first = browser.stop('manual');
    const second = browser.stop('manual');
    expect(second).toBe(first);
    expect(browser.status()).toMatchObject({ running: false, stopping: true, pid: 424242 });

    // While stopping, ensureStarted waits for the stop; the process is still owned.
    child.finish(0);
    await first;
    expect(browser.status()).toMatchObject({ running: false, stopping: false, pid: null });
    expect(child.signals).toContain('SIGTERM');
  });

  test('slow exit defers temporary profile cleanup until the process exits', async () => {
    jest.useFakeTimers();
    mkdirSync(managedInstancesRoot(), { recursive: true });
    const profileDir = mkdtempSync(join(managedInstancesRoot(), 'stop-slow-'));
    try {
      const logs: string[] = [];
      const onExit = jest.fn();
      const browser = new BackgroundBrowser({
        enabled: true,
        bridgePort: 12307,
        token: 'test-token',
        instanceId: 'stop-slow-1',
        hasBackgroundInstance: () => true,
        profileDir,
        onExit,
        log: (message) => logs.push(message),
      });
      const child = new FakeChild();
      (browser as any).child = child;
      (browser as any).state = 'running';
      (browser as any).profileDir = profileDir;

      const stopped = browser.stop('manual');
      expect(child.signals).toEqual(['SIGTERM']);
      expect(browser.status()).toMatchObject({ running: false, stopping: true, pid: 424242 });

      // Still inside the 3s SIGTERM grace window.
      await jest.advanceTimersByTimeAsync(2999);
      expect(child.signals).toEqual(['SIGTERM']);
      expect(existsSync(profileDir)).toBe(true);
      expect(browser.status().stopping).toBe(true);

      // Grace expires, SIGKILL is sent, then the 1s finalization window ends
      // with the fake child still alive: cleanup must be deferred.
      await jest.advanceTimersByTimeAsync(1);
      expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
      await jest.advanceTimersByTimeAsync(1000);
      await stopped;

      expect(browser.status()).toMatchObject({ running: false, stopping: false, pid: null });
      expect(existsSync(profileDir)).toBe(true);
      expect((browser as any).deferredChild).toBe(child);
      expect(logs.some((line) => line.includes('deferring profile cleanup'))).toBe(true);
      expect(onExit).toHaveBeenCalledTimes(1);
      expect(onExit).toHaveBeenCalledWith('stop-slow-1', 'manual');

      // The real exit releases the deferred cleanup and its profile.
      child.finish(0);
      expect((browser as any).deferredChild).toBeNull();
      expect(existsSync(profileDir)).toBe(false);
      expect(onExit).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
      rmSync(profileDir, { recursive: true, force: true });
    }
  });
});

describe('background browser process hardening', () => {
  test('spawn env strips CHROME_MCP_* (including the bridge token)', () => {
    const env = buildBackgroundBrowserEnv({
      PATH: '/usr/bin',
      HOME: '/home/user',
      CHROME_MCP_BRIDGE_TOKEN: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      CHROME_MCP_BROWSER_PATH: '/usr/bin/chromium',
      CHROME_MCP_BACKGROUND_NO_SANDBOX: '1',
      CHROME_MCP_PORT: '12307',
      UNRELATED: 'kept',
    });

    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/user', UNRELATED: 'kept' });
    expect(env.CHROME_MCP_BRIDGE_TOKEN).toBeUndefined();
    expect(env.CHROME_MCP_BROWSER_PATH).toBeUndefined();
  });

  test('root on Linux cannot implicitly enable --no-sandbox', () => {
    const rootNoOptIn = resolveNoSandboxPolicy({ platform: 'linux', uid: 0, env: {} });
    expect(rootNoOptIn.noSandbox).toBe(false);
    expect(rootNoOptIn.error).toMatch(/CHROME_MCP_BACKGROUND_NO_SANDBOX=1/);

    const rootOptIn = resolveNoSandboxPolicy({
      platform: 'linux',
      uid: 0,
      env: { CHROME_MCP_BACKGROUND_NO_SANDBOX: '1' },
    });
    expect(rootOptIn.noSandbox).toBe(true);
    expect(rootOptIn.error).toBeUndefined();

    const user = resolveNoSandboxPolicy({ platform: 'linux', uid: 1000, env: {} });
    expect(user.noSandbox).toBe(false);
    expect(user.error).toBeUndefined();

    const explicit = resolveNoSandboxPolicy({
      platform: 'linux',
      uid: 1000,
      env: { CHROME_MCP_BACKGROUND_NO_SANDBOX: '1' },
    });
    expect(explicit.noSandbox).toBe(true);
  });
});
