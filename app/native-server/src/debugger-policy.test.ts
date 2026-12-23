import { afterEach, describe, expect, test } from '@jest/globals';
import { collectToolsForList, configureTools, preflightToolCall } from './mcp/register-tools';

function setPolicy(security: Record<string, unknown> = {}, profile: string = 'full'): void {
  configureTools({
    security: {
      allowedOrigins: [],
      blockedOrigins: [],
      allowedTools: [],
      disabledTools: [],
      readOnly: false,
      ...security,
    },
    securityConfigPath: '/nonexistent/chrome-mcp-plus/config.json',
    toolProfile: profile,
  });
}

const DEBUGGER_TOOLS = [
  'chrome_debugger_breakpoint',
  'chrome_debugger_control',
  'chrome_debugger_inspect',
  'chrome_debugger_script',
  'chrome_debugger_save_script',
];

afterEach(() => {
  setPolicy();
});

describe('debugger tools read-only policy', () => {
  test('all debugger tools are denied by default in read-only mode', () => {
    setPolicy({ readOnly: true });
    for (const name of DEBUGGER_TOOLS) {
      expect(preflightToolCall(name, { action: 'list', tabId: 1 })?.isError).toBe(true);
    }
  });

  test('opted-in debugger tools restrict actions to read-only checks', () => {
    setPolicy({ readOnly: true, allowedTools: DEBUGGER_TOOLS });

    expect(preflightToolCall('chrome_debugger_breakpoint', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_debugger_breakpoint', { action: 'add' })?.isError).toBe(true);

    expect(preflightToolCall('chrome_debugger_control', { action: 'status' })).toBeNull();
    expect(preflightToolCall('chrome_debugger_control', { action: 'resume' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_debugger_control', { action: 'stop' })?.isError).toBe(true);

    expect(preflightToolCall('chrome_debugger_inspect', { action: 'frames' })).toBeNull();
    expect(preflightToolCall('chrome_debugger_inspect', { action: 'scopes' })).toBeNull();
    expect(preflightToolCall('chrome_debugger_inspect', { action: 'scope_props' })).toBeNull();
    expect(preflightToolCall('chrome_debugger_inspect', { action: 'evaluate' })?.isError).toBe(
      true,
    );

    expect(preflightToolCall('chrome_debugger_script', { action: 'list' })).toBeNull();
    expect(
      preflightToolCall('chrome_debugger_script', { action: 'search', query: 'x' }),
    ).toBeNull();
    expect(
      preflightToolCall('chrome_debugger_script', { action: 'get', scriptId: '1' }),
    ).toBeNull();

    // Saving files is never part of the read-only action set; only an explicit
    // operator allow-list can opt it in.
    expect(
      preflightToolCall('chrome_debugger_save_script', { scriptId: '1' })?.isError,
    ).toBeFalsy();
  });
});

describe('debugger tools origin policy', () => {
  test('checks concrete url arguments against allowedOrigins', () => {
    setPolicy({ allowedOrigins: ['https://allowed.test'] });
    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'url',
        url: 'https://blocked.test/app.js',
        lineNumber: 1,
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'url',
        url: 'https://allowed.test/app.js',
        lineNumber: 1,
      }),
    ).toBeNull();
    expect(
      preflightToolCall('chrome_debugger_save_script', {
        url: 'https://blocked.test/app.js',
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_script', {
        action: 'get',
        url: 'https://blocked.test/app.js',
      })?.isError,
    ).toBe(true);
  });
});

describe('debugger tools profiles', () => {
  test('minimal omits debugger tools; core exposes the flow trio; full exposes all five', async () => {
    setPolicy({}, 'minimal');
    const minimal = new Set(
      (await collectToolsForList('minimal', async () => [])).map((tool) => tool.name),
    );
    for (const name of DEBUGGER_TOOLS) expect(minimal.has(name)).toBe(false);

    setPolicy({}, 'core');
    const core = new Set(
      (await collectToolsForList('core', async () => [])).map((tool) => tool.name),
    );
    expect(core.has('chrome_debugger_breakpoint')).toBe(true);
    expect(core.has('chrome_debugger_control')).toBe(true);
    expect(core.has('chrome_debugger_inspect')).toBe(true);
    expect(core.has('chrome_debugger_script')).toBe(false);
    expect(core.has('chrome_debugger_save_script')).toBe(false);

    setPolicy({}, 'full');
    const full = new Set(
      (await collectToolsForList('full', async () => [])).map((tool) => tool.name),
    );
    for (const name of DEBUGGER_TOOLS) expect(full.has(name)).toBe(true);
  });
});

describe('debugger source targeting policy hardening', () => {
  test('denies urlRegex, scriptId, urlContains and type=script while origin rules are active', () => {
    setPolicy({ allowedOrigins: ['https://allowed.test'] });

    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'url',
        urlRegex: 'allowed\\.test',
        lineNumber: 1,
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'script',
        scriptId: 's1',
        lineNumber: 1,
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'script',
        text: 'app.js',
        lineNumber: 1,
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'xhr',
        xhrUrl: 'https://blocked.test/api',
      })?.isError,
    ).toBe(true);

    expect(
      preflightToolCall('chrome_debugger_script', { action: 'get', scriptId: 's1' })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_script', {
        action: 'search',
        query: 'x',
        scriptId: 's1',
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_script', {
        action: 'list',
        urlContains: 'allowed',
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_debugger_script', {
        action: 'list',
        urlContains: 'allowed',
        regex: true,
      })?.isError,
    ).toBe(true);
    expect(preflightToolCall('chrome_debugger_save_script', { scriptId: 's1' })?.isError).toBe(
      true,
    );

    // Concrete allowed URLs remain usable.
    expect(
      preflightToolCall('chrome_debugger_script', {
        action: 'get',
        url: 'https://allowed.test/app.js',
      }),
    ).toBeNull();
    expect(
      preflightToolCall('chrome_debugger_save_script', {
        url: 'https://allowed.test/app.js',
      }),
    ).toBeNull();
  });

  test('without origin rules debugger source targeting remains available', () => {
    setPolicy({});
    expect(
      preflightToolCall('chrome_debugger_script', { action: 'get', scriptId: 's1' }),
    ).toBeNull();
    expect(
      preflightToolCall('chrome_debugger_breakpoint', {
        action: 'add',
        type: 'url',
        urlRegex: 'x',
        lineNumber: 1,
      }),
    ).toBeNull();
  });
});
