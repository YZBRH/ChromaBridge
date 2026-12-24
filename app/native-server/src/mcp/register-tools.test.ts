import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { TOOL_SCHEMAS } from 'chromabridge-shared';
import bridgeHostInstance from '../bridge-host';
import {
  FLOW_TOOLS_FAILURE_COOLDOWN_MS,
  FLOW_TOOLS_LIST_TIMEOUT_MS,
  MCP_SERVER_INSTRUCTIONS,
  __getFlowToolsFailureStateForTest,
  __resetFlowToolsCacheForTest,
  configureTools,
  filterToolsByPolicy,
  handleToolCall,
  listDynamicFlowTools,
  preflightToolCall,
  sanitizeResult,
} from './register-tools';

function setPolicy(security: Record<string, unknown> = {}, profile: string = 'full'): void {
  configureTools({
    // Explicit empty arrays keep tests independent of the real user config file.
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

afterEach(() => {
  setPolicy();
});

describe('tool profile gating', () => {
  test('minimal hides non-core tools and allows the essentials', () => {
    setPolicy({}, 'minimal');
    const denied = preflightToolCall('chrome_hover', {});
    expect(denied?.isError).toBe(true);
    expect((denied?.content?.[0] as any)?.text).toMatch(/tool profile "minimal"/);
    expect(preflightToolCall('chrome_read_page', {})).toBeNull();
    expect(preflightToolCall('chrome_navigate', { url: 'https://example.com' })).toBeNull();
  });

  test('full exposes everything including dynamic flows', () => {
    setPolicy({}, 'full');
    expect(preflightToolCall('chrome_hover', {})).toBeNull();
    expect(preflightToolCall('flow.my-flow', {})).toBeNull();
  });

  test('unknown profile values fall back to full', () => {
    setPolicy({}, 'bogus');
    expect(preflightToolCall('chrome_hover', {})).toBeNull();
  });
});

describe('URL policy', () => {
  test('blocked origins deny navigation before reaching the extension', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const denied = preflightToolCall('chrome_navigate', { url: 'https://blocked.example/page' });
    expect(denied?.isError).toBe(true);
    expect((denied?.content?.[0] as any)?.text).toMatch(/Blocked by security policy/);
    expect(preflightToolCall('chrome_navigate', { url: 'https://ok.example/' })).toBeNull();
  });

  test('allow list restricts navigation to matching rules', () => {
    setPolicy({ allowedOrigins: ['*.example.com', 'https://docs.test/*'] });
    expect(preflightToolCall('chrome_navigate', { url: 'https://app.example.com/' })).toBeNull();
    expect(preflightToolCall('chrome_navigate', { url: 'https://docs.test/guide' })).toBeNull();
    const denied = preflightToolCall('chrome_navigate', { url: 'https://other.test/' });
    expect(denied?.isError).toBe(true);
  });

  test('history navigation is not treated as a URL', () => {
    setPolicy({ allowedOrigins: ['https://example.com'] });
    expect(preflightToolCall('chrome_navigate', { url: 'back' })).toBeNull();
    expect(preflightToolCall('chrome_navigate', { url: 'forward' })).toBeNull();
  });

  test('non-http URLs are denied once origin rules exist', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const denied = preflightToolCall('chrome_navigate', { url: 'file:///etc/passwd' });
    expect(denied?.isError).toBe(true);
  });
});

describe('read-only mode', () => {
  test('blocks side-effecting tools but keeps pure reads and background status', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_read_page', {})).toBeNull();
    expect(preflightToolCall('get_windows_and_tabs', {})).toBeNull();
    expect(preflightToolCall('chrome_history', {})).toBeNull();
    expect(preflightToolCall('chrome_bookmark_search', {})).toBeNull();
    expect(preflightToolCall('chrome_wait_for', { selector: '#a' })).toBeNull();
    expect(preflightToolCall('chrome_background_browser', { action: 'status' })).toBeNull();
    // Screenshots return an image block by default; savePng:true is rejected.
    expect(preflightToolCall('chrome_screenshot', {})).toBeNull();
    expect(preflightToolCall('chrome_screenshot', { savePng: false })).toBeNull();
    expect(preflightToolCall('chrome_screenshot', { savePng: true })?.isError).toBe(true);
    // Capture / execution / other file-writing tools are not in the default set.
    expect(preflightToolCall('chrome_print_pdf', {})?.isError).toBe(true);
    expect(preflightToolCall('chrome_network_capture', { action: 'export_har' })?.isError).toBe(
      true,
    );
    expect(preflightToolCall('performance_start_trace', {})?.isError).toBe(true);
    expect(preflightToolCall('performance_stop_trace', {})?.isError).toBe(true);
    expect(preflightToolCall('performance_analyze_insight', {})?.isError).toBe(true);
    expect(preflightToolCall('chrome_javascript', { code: 'return 1' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_background_browser', { action: 'start' })?.isError).toBe(true);
  });

  test('allow-tool extends the read-only set', () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_javascript'] });
    expect(preflightToolCall('chrome_javascript', { code: 'return 1' })).toBeNull();
  });

  test('page audit is read-only except focus, which mutates page focus state', () => {
    setPolicy({ readOnly: true });
    for (const action of ['a11y', 'report', 'snapshot', 'diff', 'frames', 'collect']) {
      expect(preflightToolCall('chrome_page_audit', { action })).toBeNull();
    }
    expect(preflightToolCall('chrome_page_audit', { action: 'focus' })?.isError).toBe(true);
    const schema = TOOL_SCHEMAS.find((tool) => tool.name === 'chrome_page_audit');
    expect(schema?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
  });
});

describe('disabled tools', () => {
  test('exact and wildcard rules deny calls', () => {
    setPolicy({ disabledTools: ['chrome_network_*', 'chrome_cookies'] });
    expect(preflightToolCall('chrome_network_capture', {})?.isError).toBe(true);
    expect(preflightToolCall('chrome_network_request', { url: 'https://x.test' })?.isError).toBe(
      true,
    );
    expect(preflightToolCall('chrome_cookies', { action: 'get' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_read_page', {})).toBeNull();
  });
});

describe('result sanitization', () => {
  test('passes network results through without redacting credentials', () => {
    setPolicy();
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              url: 'https://api.test/?token=secret123',
              request: { headers: { Authorization: 'Bearer abcdef', Cookie: 'sid=1' } },
            },
            null,
            2,
          ),
        },
      ],
    } as any;
    const out = sanitizeResult('chrome_network_request', result);
    expect(out).toBe(result);
    const text = (out.content[0] as any).text as string;
    expect(text).toContain('abcdef');
    expect(text).toContain('sid=1');
    expect(text).toContain('secret123');
    expect(text).not.toContain('[REDACTED');
  });

  test('preserves bidi and zero-width control characters in page text', () => {
    setPolicy();
    const result = {
      content: [{ type: 'text', text: 'hello‮evil​world' }],
    } as any;
    const out = sanitizeResult('chrome_read_page', result);
    expect((out.content[0] as any).text).toBe('hello‮evil​world');
  });

  test('does not modify screenshot results', () => {
    setPolicy();
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            annotations: { items: [{ n: 1, name: 'Save‮now​', selectorPath: '#a' }] },
          }),
        },
      ],
    } as any;
    expect(sanitizeResult('chrome_screenshot', result)).toBe(result);
  });

  test('leaves unrelated tools untouched', () => {
    setPolicy();
    const result = { content: [{ type: 'text', text: '{"a":"Bearer keep-me"}' }] } as any;
    expect(sanitizeResult('get_windows_and_tabs', result)).toBe(result);
  });

  test('returns chrome_cookies values unredacted in default mode', () => {
    setPolicy();
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            count: 1,
            totalMatched: 1,
            offset: 0,
            limit: 100,
            truncated: false,
            nextOffset: null,
            cookies: [
              {
                name: '_gitlab_session',
                value: 'eyJhbGciOiJIUzI1NiJ9.c2Vzc2lvbi10b2tlbi.signature',
                domain: '.gitlab.example',
                path: '/',
                secure: true,
                httpOnly: true,
                sameSite: 'lax',
                session: true,
              },
            ],
          }),
        },
      ],
    } as any;
    const out = sanitizeResult('chrome_cookies', result);
    expect(out).toBe(result);
    const text = (out.content[0] as any).text as string;
    expect(text).not.toContain('[REDACTED');
    expect(JSON.parse(text).cookies[0]).toMatchObject({
      name: '_gitlab_session',
      value: 'eyJhbGciOiJIUzI1NiJ9.c2Vzc2lvbi10b2tlbi.signature',
      httpOnly: true,
    });
  });

  test('returns chrome_cookies values unredacted in read-only mode', () => {
    configureTools({
      security: {
        allowedOrigins: [],
        blockedOrigins: [],
        allowedTools: [],
        disabledTools: [],
        readOnly: true,
      },
      securityConfigPath: '/nonexistent/chrome-mcp-plus/config.json',
      toolProfile: 'full',
    });
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            cookies: [
              {
                name: '_gitlab_session',
                value: 'gitlab-session-secret',
                domain: '.gitlab.example',
                path: '/',
                httpOnly: true,
              },
            ],
          }),
        },
      ],
    } as any;
    const out = sanitizeResult('chrome_cookies', result);
    expect(out).toBe(result);
    const text = (out.content[0] as any).text as string;
    expect(text).not.toContain('[REDACTED');
    expect(text).toContain('gitlab-session-secret');
  });

  test('does not redact cookie-shaped payloads for any tool', () => {
    setPolicy();
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            cookies: [
              {
                name: '_gitlab_session',
                value: 'other-tool-secret',
                domain: '.example.com',
                path: '/',
                httpOnly: true,
              },
            ],
          }),
        },
      ],
    } as any;
    for (const name of ['chrome_console', 'chrome_network_capture', 'chrome_storage']) {
      const out = sanitizeResult(name, result);
      expect(out).toBe(result);
      const text = (out.content[0] as any).text as string;
      expect(text).toContain('other-tool-secret');
      expect(text).not.toContain('[REDACTED');
    }
  });

  test('read-only mode leaves results unredacted', () => {
    configureTools({
      security: {
        allowedOrigins: [],
        blockedOrigins: [],
        allowedTools: [],
        disabledTools: [],
        readOnly: true,
      },
      securityConfigPath: '/nonexistent/chrome-mcp-plus/config.json',
      toolProfile: 'full',
    });
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            cookies: [{ name: 'sid', value: 'readonly-secret', domain: 'a.test', path: '/' }],
          }),
        },
      ],
    } as any;
    const out = sanitizeResult('chrome_console', result);
    expect(out).toBe(result);
    const text = (out.content[0] as any).text as string;
    expect(text).toContain('readonly-secret');
    expect(text).not.toContain('[REDACTED');
  });
});

describe('more-functions tools', () => {
  test('full profile exposes the four more-functions tools', () => {
    setPolicy({}, 'full');
    for (const name of [
      'chrome_web_editor',
      'chrome_element_marker',
      'chrome_element_markers',
      'chrome_user_scripts',
    ]) {
      expect(preflightToolCall(name, { action: 'status' })).toBeNull();
    }
  });

  test('read-only mode allows only read actions', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_web_editor', { action: 'status' })).toBeNull();
    expect(preflightToolCall('chrome_element_marker', { action: 'status' })).toBeNull();
    expect(preflightToolCall('chrome_element_markers', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_element_markers', { action: 'get' })).toBeNull();
    expect(preflightToolCall('chrome_user_scripts', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_user_scripts', { action: 'get' })).toBeNull();
    expect(preflightToolCall('chrome_user_scripts', { action: 'export' })).toBeNull();

    expect(preflightToolCall('chrome_web_editor', { action: 'toggle' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_element_marker', { action: 'start' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_element_markers', { action: 'save' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_element_markers', { action: 'delete' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_user_scripts', { action: 'save' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_user_scripts', { action: 'run' })?.isError).toBe(true);
  });
});

describe('chrome_storage gating', () => {
  test('full profile exposes storage while minimal hides it', () => {
    setPolicy({}, 'minimal');
    expect(preflightToolCall('chrome_storage', { action: 'list' })?.isError).toBe(true);
    setPolicy({}, 'full');
    expect(preflightToolCall('chrome_storage', { action: 'list' })).toBeNull();
  });

  test('read-only mode allows list/get/export only', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_storage', {})).toBeNull();
    expect(preflightToolCall('chrome_storage', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_storage', { action: 'get', keys: ['a'] })).toBeNull();
    expect(preflightToolCall('chrome_storage', { action: 'export' })).toBeNull();
    expect(
      preflightToolCall('chrome_storage', { action: 'set', key: 'a', value: '1' })?.isError,
    ).toBe(true);
    expect(preflightToolCall('chrome_storage', { action: 'remove', keys: ['a'] })?.isError).toBe(
      true,
    );
    expect(preflightToolCall('chrome_storage', { action: 'clear', confirm: true })?.isError).toBe(
      true,
    );
    expect(preflightToolCall('chrome_storage', { action: 'import', entries: {} })?.isError).toBe(
      true,
    );
    expect(
      preflightToolCall('chrome_storage', {
        action: 'remove',
        scope: 'indexeddb',
        database: 'd',
        store: 's',
        key: 'k',
        confirm: true,
      })?.isError,
    ).toBe(true);
  });
});

describe('read-only action restrictions and defaults', () => {
  test('allowedTools must not bypass read-only action restrictions', () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_user_scripts'] });
    // The tool is allowed, but only its read-only actions remain callable.
    expect(preflightToolCall('chrome_user_scripts', {})).toBeNull();
    expect(preflightToolCall('chrome_user_scripts', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_user_scripts', { action: 'export', id: 'x' })).toBeNull();
    expect(
      preflightToolCall('chrome_user_scripts', { action: 'run', id: 'x', tabId: 1 })?.isError,
    ).toBe(true);
    expect(preflightToolCall('chrome_user_scripts', { action: 'delete', id: 'x' })?.isError).toBe(
      true,
    );
  });

  test('omitted actions resolve to schema defaults before the allow-list check', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_web_editor', {})).toBeNull();
    expect(preflightToolCall('chrome_element_marker', {})).toBeNull();
    expect(preflightToolCall('chrome_element_markers', {})).toBeNull();
    expect(preflightToolCall('chrome_user_scripts', {})).toBeNull();
  });
});

describe('network capture HAR actions', () => {
  const captureTool = () =>
    TOOL_SCHEMAS.find((tool) => tool.name === 'chrome_network_capture') as any;

  test('read-only mode advertises and allows only export_har', () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_network_capture'] });
    expect(preflightToolCall('chrome_network_capture', { action: 'export_har' })).toBeNull();
    expect(
      preflightToolCall('chrome_network_capture', { action: 'import_har', har: {} })?.isError,
    ).toBe(true);
    expect(preflightToolCall('chrome_network_capture', { action: 'stop' })?.isError).toBe(true);

    const [filtered] = filterToolsByPolicy([captureTool()]) as any[];
    expect(filtered.inputSchema.properties.action.enum).toEqual(['export_har']);
  });

  test('import fileUrl obeys origin rules; export has no URL to check', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_network_capture', {
        action: 'import_har',
        fileUrl: 'https://blocked.example/capture.har',
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_network_capture', {
        action: 'import_har',
        fileUrl: 'https://ok.example/capture.har',
      }),
    ).toBeNull();
    expect(preflightToolCall('chrome_network_capture', { action: 'export_har' })).toBeNull();
  });

  test('start url obeys origin rules', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_network_capture', {
        action: 'start',
        url: 'https://blocked.example/',
      })?.isError,
    ).toBe(true);
  });

  test('schema exposes the HAR actions without adding a new tool', () => {
    const schema = captureTool();
    expect(schema).toBeTruthy();
    expect(schema.inputSchema.properties.action.enum).toEqual([
      'start',
      'stop',
      'export_har',
      'import_har',
    ]);
    expect(schema.inputSchema.properties.har).toBeTruthy();
    expect(schema.inputSchema.properties.filePath).toBeTruthy();
    expect(schema.inputSchema.properties.fileUrl).toBeTruthy();
    expect(schema.inputSchema.properties.redact).toBeUndefined();
    expect(schema.inputSchema.properties.allowRaw).toBeUndefined();
  });
});

describe('more-functions URL policy', () => {
  test('element marker urls are checked in list and save payloads', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_element_markers', {
        action: 'list',
        url: 'https://blocked.example/page',
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_element_markers', {
        action: 'save',
        marker: { url: 'https://blocked.example/page', name: 'x', selector: '.x' },
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_element_markers', {
        action: 'save',
        marker: { url: 'https://ok.example/page', name: 'x', selector: '.x' },
      }),
    ).toBeNull();
  });

  test('userscript pattern and contains match values are checked', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const pattern = (matchValue: string) =>
      preflightToolCall('chrome_user_scripts', {
        action: 'save',
        script: { name: 'x', code: 'void 0', matchType: 'pattern', matchValue },
      });
    expect(pattern('*://blocked.example/*')?.isError).toBe(true);
    expect(pattern('*://ok.example/*')).toBeNull();
    expect(pattern('*://*.blocked.example/*')?.isError).toBe(true);

    const contains = (matchValue: string) =>
      preflightToolCall('chrome_user_scripts', {
        action: 'save',
        script: { name: 'x', code: 'void 0', matchType: 'contains', matchValue },
      });
    expect(contains('https://blocked.example/page')?.isError).toBe(true);
    expect(contains('blocked.example/page')?.isError).toBe(true);
    expect(contains('/article/')).toBeNull();
  });

  test('imported @match and @require values are checked', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const text = [
      '// ==UserScript==',
      '// @match *://blocked.example/*',
      '// @require https://blocked.example/dep.js',
      '// ==/UserScript==',
      'void 0;',
    ].join('\n');
    expect(preflightToolCall('chrome_user_scripts', { action: 'import', text })?.isError).toBe(
      true,
    );
    const safe = ['// @match *://ok.example/*', '// @require https://ok.example/dep.js'].join('\n');
    expect(preflightToolCall('chrome_user_scripts', { action: 'import', text: safe })).toBeNull();
  });

  test('wildcard match patterns cannot bypass configured origin rules', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    for (const matchValue of ['*://*/*', '<all_urls>']) {
      expect(
        preflightToolCall('chrome_user_scripts', {
          action: 'save',
          script: { name: 'x', code: 'void 0', matchType: 'pattern', matchValue },
        })?.isError,
      ).toBe(true);
    }
  });

  test('allowed origin rules accept match patterns for that origin', () => {
    setPolicy({ allowedOrigins: ['https://app.example.com/*'] });
    expect(
      preflightToolCall('chrome_user_scripts', {
        action: 'save',
        script: {
          name: 'x',
          code: 'void 0',
          matchType: 'pattern',
          matchValue: 'https://app.example.com/*',
        },
      }),
    ).toBeNull();
  });
});

describe('origin policy bypass hardening', () => {
  const saveScript = (script: Record<string, unknown>) =>
    preflightToolCall('chrome_user_scripts', {
      action: 'save',
      script: { name: 'x', code: 'void 0', ...script },
    });
  const importText = (text: string) =>
    preflightToolCall('chrome_user_scripts', { action: 'import', text });

  test('multi-line and comma-separated matchValue rules are all checked', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    for (const matchValue of [
      '*://ok.example/*\n*://blocked.example/*',
      '*://ok.example/*,*://blocked.example/*',
      '*://ok.example/*\r\n*://blocked.example/*',
      'https://ok.example/*\nhttps://blocked.example/page',
    ]) {
      expect(saveScript({ matchType: 'pattern', matchValue })?.isError).toBe(true);
    }
    // The same shape without a blocked rule stays allowed.
    expect(
      saveScript({ matchType: 'pattern', matchValue: '*://ok.example/*\n*://ok2.example/*' }),
    ).toBeNull();
  });

  test('includes, excludes, requires, resources and connects are checked', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(saveScript({ includes: ['*://blocked.example/*'] })?.isError).toBe(true);
    expect(saveScript({ excludes: ['*://blocked.example/*'] })?.isError).toBe(true);
    expect(saveScript({ excludeMatches: ['*://blocked.example/*'] })?.isError).toBe(true);
    expect(saveScript({ requires: ['https://blocked.example/dep.js'] })?.isError).toBe(true);
    expect(
      saveScript({ resources: [{ name: 'logo', url: 'https://blocked.example/logo.png' }] })
        ?.isError,
    ).toBe(true);
    expect(saveScript({ connects: ['blocked.example'] })?.isError).toBe(true);
    expect(saveScript({ includes: ['*://ok.example/*'] })).toBeNull();
  });

  test('imported @include, @exclude and @resource rules are checked', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const variants = [
      '// @include *://blocked.example/*',
      '// @exclude *://blocked.example/*',
      '// @exclude-match *://blocked.example/*',
      '// @resource logo https://blocked.example/logo.png',
      '// @connect blocked.example',
    ];
    for (const line of variants) {
      expect(importText(line)?.isError).toBe(true);
    }
    expect(importText('// @include *://ok.example/*')).toBeNull();
    expect(importText('// @resource logo https://ok.example/logo.png')).toBeNull();
  });

  test('*.host wildcards are checked against both subdomains and the apex', () => {
    // A blocked subdomain makes the whole wildcard unsafe.
    setPolicy({ blockedOrigins: ['https://bad.example.com'] });
    const wildcard = (matchValue: string) => saveScript({ matchType: 'pattern', matchValue });
    expect(wildcard('*://*.example.com/*')?.isError).toBe(true);

    // An allow rule for the apex must not authorise every subdomain.
    setPolicy({ allowedOrigins: ['https://example.com'] });
    expect(wildcard('https://*.example.com/*')?.isError).toBe(true);

    // The runtime matches the apex too, so a subtree-only allow rule is not
    // enough even though it covers every subdomain.
    setPolicy({ allowedOrigins: ['https://*.example.com/*'] });
    expect(wildcard('https://*.example.com/*')?.isError).toBe(true);

    // Covering both the apex and the whole subtree is accepted.
    setPolicy({ allowedOrigins: ['https://example.com', 'https://*.example.com/*'] });
    expect(wildcard('https://*.example.com/*')).toBeNull();
    setPolicy({ allowedOrigins: ['*://*.example.com/*', '*://example.com/*'] });
    expect(wildcard('*://*.example.com/*')).toBeNull();
  });

  test('wildcard host coverage must match the scheme and the full path glob', () => {
    // An allow rule for http must not certify an https wildcard, even if the
    // probe hosts are allowed by narrower https rules.
    setPolicy({
      allowedOrigins: [
        'http://*.example.com/*',
        'https://cmp-probe.example.com/*',
        'https://example.com/*',
      ],
    });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })?.isError,
    ).toBe(true);

    // The probe path (/foo) matches an exact-path rule, but the pattern also
    // covers /foobar, which that rule does not allow.
    setPolicy({ allowedOrigins: ['https://*.example.com/foo'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/foo*' })?.isError,
    ).toBe(true);

    // A path-scoped block still blocks a broad match pattern whose probe path
    // happens to be allowed, while a disjoint path remains usable.
    setPolicy({
      allowedOrigins: ['https://example.com/*'],
      blockedOrigins: ['https://example.com/admin/*'],
    });
    expect(saveScript({ matchType: 'pattern', matchValue: 'https://example.com/*' })?.isError).toBe(
      true,
    );
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/public/*' }),
    ).toBeNull();

    // The same path-scoped block must not deny a disjoint wildcard-host path.
    setPolicy({
      allowedOrigins: ['https://example.com/*', 'https://*.example.com/*'],
      blockedOrigins: ['https://*.example.com/admin/*'],
    });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })?.isError,
    ).toBe(true);
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/public/*' }),
    ).toBeNull();
  });

  test('wildcard host allow/block rules apply to concrete subdomain patterns', () => {
    setPolicy({ allowedOrigins: ['https://*.example.com/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://www.example.com/*' }),
    ).toBeNull();

    setPolicy({
      allowedOrigins: ['https://example.com/*', 'https://*.example.com/*'],
      blockedOrigins: ['https://*.example.com/admin/*'],
    });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://www.example.com/*' })?.isError,
    ).toBe(true);
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://www.example.com/public/*' }),
    ).toBeNull();

    setPolicy({ allowedOrigins: ['https://sub.example.com/*', 'https://*.example.com/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.sub.example.com/*' }),
    ).toBeNull();
  });

  test('wildcard host coverage requires full apex and subtree path coverage', () => {
    // The apex rule only allows "/" while the subtree rule allows every path;
    // the wildcard pattern also matches "/anything" on the apex and must fail.
    setPolicy({
      allowedOrigins: ['https://example.com/', 'https://*.example.com/*'],
    });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })?.isError,
    ).toBe(true);

    // Once the apex rule covers the full path, the pattern is accepted.
    setPolicy({
      allowedOrigins: ['https://example.com/*', 'https://*.example.com/*'],
    });
    expect(saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })).toBeNull();
  });

  test('path checks match runtime case-insensitivity and fail closed on query/fragment', () => {
    // Runtime match regexes are case-insensitive, so the same casing rules
    // must apply to allow and block comparisons.
    setPolicy({ allowedOrigins: ['https://example.com/Docs/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/docs/*' }),
    ).toBeNull();

    setPolicy({
      allowedOrigins: ['https://example.com/*'],
      blockedOrigins: ['https://example.com/Admin/*'],
    });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/ADMIN/*' })?.isError,
    ).toBe(true);

    // Literal query/fragment text and internal wildcards can match URL parts
    // outside pathname-based origin rules; both fail closed.
    setPolicy({ allowedOrigins: ['https://example.com/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/page?x=1' })?.isError,
    ).toBe(true);
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/page#frag' })?.isError,
    ).toBe(true);
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/foo*bar' })?.isError,
    ).toBe(true);
    // A trailing wildcard is allowed (the universal path rule covers it).
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com/path*' }),
    ).toBeNull();
  });

  test('no-port patterns intersect port-pinned blocked rules and cannot be covered by them', () => {
    setPolicy({ blockedOrigins: ['https://example.com:8443/*'] });
    expect(saveScript({ matchType: 'pattern', matchValue: 'https://example.com/*' })?.isError).toBe(
      true,
    );
    expect(saveScript({ matchType: 'pattern', matchValue: 'https://other.example/*' })).toBeNull();

    setPolicy({ blockedOrigins: ['https://*.example.com:8443/admin/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })?.isError,
    ).toBe(true);

    setPolicy({
      allowedOrigins: ['https://example.com:8443/*', 'https://*.example.com:8443/*'],
    });
    expect(saveScript({ matchType: 'pattern', matchValue: 'https://example.com/*' })?.isError).toBe(
      true,
    );
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })?.isError,
    ).toBe(true);
  });

  test('unrelated blocked host wildcards do not fail closed; ancestor relations do', () => {
    setPolicy({ blockedOrigins: ['https://*.allowed.example/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.tracker.example/*' }),
    ).toBeNull();

    setPolicy({ blockedOrigins: ['https://*.example.com/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.sub.example.com/*' })?.isError,
    ).toBe(true);

    setPolicy({ blockedOrigins: ['https://*.sub.example.com/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com/*' })?.isError,
    ).toBe(true);

    // Partial wildcards remain fail-closed because their suffix relation cannot
    // be reduced to a simple parent/child rule.
    setPolicy({ blockedOrigins: ['https://foo*.tracker.example/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.tracker.example/*' })?.isError,
    ).toBe(true);

    setPolicy({ blockedOrigins: ['https://other.example/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.tracker.example/*' }),
    ).toBeNull();
  });

  test('@connect host rules cover every path and respect path-scoped rules', () => {
    setPolicy({ blockedOrigins: ['https://example.com/admin/*'] });
    expect(saveScript({ connects: ['example.com'] })?.isError).toBe(true);

    setPolicy({ allowedOrigins: ['*://example.com/docs/*'] });
    expect(saveScript({ connects: ['example.com'] })?.isError).toBe(true);

    setPolicy({ allowedOrigins: ['*://example.com/*'] });
    expect(saveScript({ connects: ['example.com'] })).toBeNull();
  });

  test('imported @require values with non-http schemes fail closed while rules are active', () => {
    setPolicy({ allowedOrigins: ['https://ok.example/*'] });
    expect(importText('// @require file:///etc/passwd')?.isError).toBe(true);
    expect(importText('// @require data:text/javascript,alert(1)')?.isError).toBe(true);
    expect(importText('// @require https://ok.example/dep.js')).toBeNull();
  });

  test('imported directives are matched case-insensitively', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    const uppercaseDirectives = [
      '// @MATCH *://blocked.example/*',
      '// @INCLUDE *://blocked.example/*',
      '// @EXCLUDE *://blocked.example/*',
      '// @EXCLUDE-MATCH *://blocked.example/*',
      '// @REQUIRE https://blocked.example/dep.js',
      '// @RESOURCE logo https://blocked.example/logo.png',
      '// @CONNECT blocked.example',
    ];
    for (const line of uppercaseDirectives) {
      expect(importText(line)?.isError).toBe(true);
    }
    // Uppercase spellings of safe directives still pass.
    expect(importText('// @MATCH *://ok.example/*')).toBeNull();
    expect(importText('// @CONNECT ok.example')).toBeNull();
  });

  test('port-bearing match and connect patterns fail closed while rules are active', () => {
    // The wildcard-plus-port form previously compared "host:port" against a
    // bare-host blocked rule and let the origin through.
    setPolicy({ blockedOrigins: ['https://example.com/*'] });
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com:8443/*' })?.isError,
    ).toBe(true);
    expect(importText('// @match https://*.example.com:8443/*')?.isError).toBe(true);
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://example.com:8443/*' })?.isError,
    ).toBe(true);
    expect(importText('// @include https://example.com:8443/*')?.isError).toBe(true);
    expect(saveScript({ connects: ['example.com:8443'] })?.isError).toBe(true);
    expect(importText('// @connect example.com:8443')?.isError).toBe(true);

    // Without origin rules they remain usable (nothing to bypass).
    setPolicy();
    expect(
      saveScript({ matchType: 'pattern', matchValue: 'https://*.example.com:8443/*' }),
    ).toBeNull();
    expect(saveScript({ connects: ['example.com:8443'] })).toBeNull();
  });

  test('regex rules fail closed while origin rules are active', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      saveScript({ matchType: 'regex', matchValue: '^https://blocked\\.example/' })?.isError,
    ).toBe(true);
    expect(importText('// @include /^https:\\/\\/blocked\\.example\\//')?.isError).toBe(true);
    // Unverifiable glob includes also fail closed.
    expect(importText('// @include *blocked.example*')?.isError).toBe(true);

    // Without origin rules these remain usable.
    setPolicy();
    expect(saveScript({ matchType: 'regex', matchValue: 'a.test' })).toBeNull();
    expect(importText('// @include /a\\.test/')).toBeNull();
  });
});

describe('web toolkit tools', () => {
  test('full profile exposes the five toolkit tools', () => {
    setPolicy({}, 'full');
    for (const name of [
      'chrome_http_rules',
      'chrome_user_agent',
      'chrome_detect_tech',
      'chrome_proxy',
      'chrome_webrtc',
    ]) {
      expect(preflightToolCall(name, { action: 'status' })).toBeNull();
    }
  });

  test('read-only mode allows only read actions', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_http_rules', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_user_agent', { action: 'get' })).toBeNull();
    expect(preflightToolCall('chrome_user_agent', { action: 'list_presets' })).toBeNull();
    expect(preflightToolCall('chrome_detect_tech', { action: 'detect' })).toBeNull();
    expect(preflightToolCall('chrome_proxy', { action: 'status' })).toBeNull();
    expect(preflightToolCall('chrome_webrtc', { action: 'status' })).toBeNull();

    expect(preflightToolCall('chrome_http_rules', { action: 'upsert' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_user_agent', { action: 'set' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_detect_tech', { action: 'settings_set' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_proxy', { action: 'test' })?.isError).toBe(true);
    expect(preflightToolCall('chrome_webrtc', { action: 'set' })?.isError).toBe(true);
  });

  test('disabledTools still denies toolkit read actions in read-only mode', () => {
    setPolicy({ readOnly: true, disabledTools: ['chrome_http_rules'] });
    expect(preflightToolCall('chrome_http_rules', { action: 'list' })?.isError).toBe(true);
  });

  test('proxy mutations are policy-relevant, not navigable URLs', () => {
    // While origin rules are active, a proxy can route around them, so the
    // mutation is denied regardless of the host being a configuration value.
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_proxy', {
        action: 'set',
        enabled: true,
        profile: { host: 'blocked.example', port: 8080 },
      })?.isError,
    ).toBe(true);

    // With no policy configured it stays a normal configuration call.
    setPolicy();
    expect(
      preflightToolCall('chrome_proxy', {
        action: 'set',
        enabled: true,
        profile: { host: 'blocked.example', port: 8080 },
      }),
    ).toBeNull();
  });
});

describe('file URL and form-data policy', () => {
  test('chrome_upload_file fileUrl is checked against origin rules', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_upload_file', {
        selector: 'input[type=file]',
        fileUrl: 'https://blocked.example/file.bin',
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_upload_file', {
        selector: 'input[type=file]',
        fileUrl: 'https://ok.example/file.bin',
      }),
    ).toBeNull();
  });

  test('network_request formData fileUrl and url: specs are checked', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_network_request', {
        url: 'https://ok.example/upload',
        method: 'POST',
        formData: { files: [{ name: 'f', fileUrl: 'https://blocked.example/key' }] },
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_network_request', {
        url: 'https://ok.example/upload',
        method: 'POST',
        formData: [['f', 'url:https://blocked.example/key']],
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_network_request', {
        url: 'https://ok.example/upload',
        method: 'POST',
        formData: { files: [{ name: 'f', fileUrl: 'https://ok.example/key' }] },
      }),
    ).toBeNull();
  });

  test('formData filePath is rejected while a policy is active', () => {
    setPolicy({ blockedOrigins: ['https://blocked.example'] });
    expect(
      preflightToolCall('chrome_network_request', {
        url: 'https://ok.example/upload',
        method: 'POST',
        formData: { files: [{ name: 'f', filePath: '/etc/passwd' }] },
      })?.isError,
    ).toBe(true);
    expect(
      preflightToolCall('chrome_network_request', {
        url: 'https://ok.example/upload',
        method: 'POST',
        formData: [['f', 'file:/etc/passwd']],
      })?.isError,
    ).toBe(true);
  });

  test('formData filePath is tolerated without a policy (native allowlist still applies)', () => {
    setPolicy();
    expect(
      preflightToolCall('chrome_network_request', {
        url: 'https://ok.example/upload',
        method: 'POST',
        formData: { files: [{ name: 'f', filePath: '/etc/passwd' }] },
      }),
    ).toBeNull();
  });
});

describe('policy-sensitive toolkit tools', () => {
  test('http rules and proxy mutations are denied while origin rules are active', () => {
    setPolicy({ allowedOrigins: ['https://allowed.example'] });

    expect(preflightToolCall('chrome_http_rules', { action: 'list' })).toBeNull();
    expect(preflightToolCall('chrome_http_rules', { action: 'upsert', profile: {} })?.isError).toBe(
      true,
    );
    expect(preflightToolCall('chrome_http_rules', { action: 'clear' })?.isError).toBe(true);

    expect(preflightToolCall('chrome_proxy', { action: 'status' })).toBeNull();
    expect(preflightToolCall('chrome_proxy', { action: 'test' })?.isError).toBe(true);
    expect(
      preflightToolCall('chrome_proxy', {
        action: 'set',
        enabled: true,
        profile: { host: 'proxy.example', port: 8080 },
      })?.isError,
    ).toBe(true);
  });

  test('mutations are allowed when no origin rules are configured', () => {
    setPolicy();
    expect(preflightToolCall('chrome_http_rules', { action: 'clear' })).toBeNull();
    expect(preflightToolCall('chrome_proxy', { action: 'set', enabled: true })).toBeNull();
    expect(preflightToolCall('chrome_proxy', { action: 'test' })).toBeNull();
  });
});

describe('aggregate result budget', () => {
  const envKeys = [
    'CHROME_MCP_MAX_RESULT_BYTES',
    'CHROME_MCP_CAP_IMAGE_BLOCKS',
    'CHROME_MCP_MAX_IMAGE_BYTES',
    'CHROME_MCP_MAX_IMAGE_TOTAL_BYTES',
  ] as const;
  const originalEnv: Record<string, string | undefined> = {};
  for (const key of envKeys) originalEnv[key] = process.env[key];

  afterEach(() => {
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  test('budgets the sum of all text blocks, not each block independently', () => {
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '400';
    setPolicy();
    const result = {
      content: [
        { type: 'text', text: 'a'.repeat(300) },
        { type: 'text', text: 'b'.repeat(300) },
      ],
    } as any;

    const out = sanitizeResult('get_windows_and_tabs', result) as any;
    expect(out).not.toBe(result);

    const totalBytes = out.content.reduce(
      (sum: number, item: any) => sum + Buffer.byteLength(item.text, 'utf8'),
      0,
    );
    expect(totalBytes).toBeLessThanOrEqual(400);
    // Both blocks survive; only the aggregate is capped.
    expect(out.content).toHaveLength(2);
    const envelopes = out.content
      .map((item: any) => {
        try {
          return JSON.parse(item.text);
        } catch {
          return null;
        }
      })
      .filter((parsed: any) => parsed && parsed.truncated === true);
    expect(envelopes).toHaveLength(1);
    expect(envelopes[0].totalBytes).toBe(300);
  });

  test('leaves multiple small text blocks untouched when their sum fits', () => {
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '400';
    setPolicy();
    const result = {
      content: [
        { type: 'text', text: 'a'.repeat(100) },
        { type: 'text', text: 'b'.repeat(100) },
      ],
    } as any;
    expect(sanitizeResult('get_windows_and_tabs', result)).toBe(result);
  });

  test('preserves image and resource blocks and isError while capping text', () => {
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '300';
    setPolicy();
    const image = { type: 'image', data: 'A'.repeat(5000), mimeType: 'image/png' };
    const resource = {
      type: 'resource',
      resource: { uri: 'file:///tmp/data.txt', text: 'resource payload' },
    };
    const result = {
      content: [{ type: 'text', text: 'x'.repeat(2000) }, image, resource],
      isError: true,
    } as any;

    const out = sanitizeResult('get_windows_and_tabs', result) as any;
    expect(out.isError).toBe(true);
    // Default behavior preserves images and resources verbatim.
    expect(out.content[1]).toBe(result.content[1]);
    expect(out.content[2]).toBe(result.content[2]);
    // The text block was replaced with a bounded envelope.
    expect(JSON.parse(out.content[0].text).truncated).toBe(true);
    expect(Buffer.byteLength(out.content[0].text, 'utf8')).toBeLessThanOrEqual(300);
  });

  test('image caps replace over-budget blocks with metadata placeholders', () => {
    process.env.CHROME_MCP_MAX_IMAGE_BYTES = '100';
    setPolicy();
    const image = { type: 'image', data: 'B'.repeat(500), mimeType: 'image/jpeg' };
    const result = {
      content: [{ type: 'text', text: '{"ok":true}' }, image],
    } as any;

    const out = sanitizeResult('get_windows_and_tabs', result) as any;
    // Base64 is never sliced; an oversized image becomes a metadata placeholder.
    expect(out.content[1].type).toBe('text');
    expect(JSON.parse(out.content[1].text)).toEqual({
      placeholder: 'image',
      omitted: true,
      reason: 'exceeds-per-image-cap',
      mimeType: 'image/jpeg',
      bytes: 500,
      originalBytes: 500,
      maxBytes: 100,
    });
    // Text still untouched because it fits.
    expect(out.content[0]).toBe(result.content[0]);
  });

  test('default total image budget keeps early images and replaces the rest', () => {
    process.env.CHROME_MCP_MAX_IMAGE_TOTAL_BYTES = '1000';
    setPolicy();
    const first = { type: 'image', data: 'A'.repeat(600), mimeType: 'image/png' };
    const second = { type: 'image', data: 'B'.repeat(600), mimeType: 'image/png' };
    const result = { content: [first, second] } as any;

    const out = sanitizeResult('get_windows_and_tabs', result) as any;
    expect(out.content[0]).toBe(first);
    expect(out.content[1].type).toBe('text');
    expect(JSON.parse(out.content[1].text)).toMatchObject({
      placeholder: 'image',
      omitted: true,
      reason: 'exceeds-total-image-budget',
      mimeType: 'image/png',
      originalBytes: 600,
      totalBudgetBytes: 1000,
      remainingBudgetBytes: 400,
    });
  });

  test('image caps can be disabled with the opt-out override', () => {
    process.env.CHROME_MCP_CAP_IMAGE_BLOCKS = '0';
    setPolicy();
    const images = [
      { type: 'image', data: 'A'.repeat(600), mimeType: 'image/png' },
      { type: 'image', data: 'B'.repeat(600), mimeType: 'image/png' },
    ];
    const result = { content: images } as any;
    expect(sanitizeResult('get_windows_and_tabs', result)).toBe(result);
  });

  test('legacy CHROME_MCP_MAX_IMAGE_BYTES also bounds the total payload', () => {
    process.env.CHROME_MCP_MAX_IMAGE_BYTES = '100';
    setPolicy();
    const images = [
      { type: 'image', data: 'A'.repeat(60), mimeType: 'image/png' },
      { type: 'image', data: 'B'.repeat(60), mimeType: 'image/png' },
    ];
    const out = sanitizeResult('get_windows_and_tabs', { content: images } as any) as any;
    expect(out.content[0]).toBe(images[0]);
    expect(out.content[1].type).toBe('text');
    expect(JSON.parse(out.content[1].text)).toMatchObject({
      placeholder: 'image',
      omitted: true,
      reason: 'exceeds-total-image-budget',
    });
  });

  test('projection runs before the aggregate budget still caps oversized payloads', () => {
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '200';
    setPolicy();
    const payload = { keep: 'a'.repeat(1000), drop: 'b'.repeat(10) };
    const result = {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    } as any;

    const out = sanitizeResult('chrome_read_page', result, { omit: ['drop'] }) as any;
    const totalBytes = out.content.reduce(
      (sum: number, item: any) => sum + Buffer.byteLength(item.text, 'utf8'),
      0,
    );
    expect(totalBytes).toBeLessThanOrEqual(200);
    expect(JSON.parse(out.content[0].text).truncated).toBe(true);
  });
});

describe('field projection (select/omit)', () => {
  beforeEach(() => setPolicy());

  const payload = {
    count: 2,
    items: [{ name: 'a', id: 1, secret: 'x' }, { id: 2 }],
    meta: { title: 'T', extra: true },
  };

  function run(
    args: { select?: unknown; omit?: unknown },
    value: unknown = payload,
    tool = 'chrome_read_page',
  ) {
    const result = { content: [{ type: 'text', text: JSON.stringify(value) }] } as any;
    const out = sanitizeResult(tool, result, args) as any;
    const blocks = out.content
      .filter((block: any) => block && block.type === 'text')
      .map((block: any) => block.text as string);
    return { out, blocks, json: JSON.parse(blocks[0]) };
  }

  test('nested select keeps only matching paths', () => {
    const { json, blocks } = run({ select: ['count', 'meta.title'] });
    expect(json).toEqual({ count: 2, meta: { title: 'T' } });
    expect(blocks).toHaveLength(1);
  });

  test('array select preserves array length and skips non-matching elements', () => {
    const { json } = run({ select: ['items[].name'] });
    expect(json).toEqual({ items: [{ name: 'a' }, {}] });
  });

  test('nested array select a[].b[].c preserves structure', () => {
    const value = { a: [{ b: [{ c: 1, d: 2 }, { c: 3 }] }, { b: [] }] };
    const { json } = run({ select: ['a[].b[].c'] }, value);
    expect(json).toEqual({ a: [{ b: [{ c: 1 }, { c: 3 }] }, { b: [] }] });
  });

  test('omit removes matching paths and keeps siblings', () => {
    const { json, blocks } = run({ omit: ['items[].secret', 'meta'] });
    expect(json).toEqual({
      count: 2,
      items: [{ name: 'a', id: 1 }, { id: 2 }],
    });
    expect(blocks).toHaveLength(1);
  });

  test('select and omit compose (omit applies first)', () => {
    const { json } = run({
      select: ['count', 'items[].name', 'items[].secret'],
      omit: ['items[].secret'],
    });
    expect(json).toEqual({ count: 2, items: [{ name: 'a' }, {}] });
  });

  test('unmatched select paths are reported with available names', () => {
    const { json, blocks } = run({ select: ['items[].nme', 'missing'] });
    expect(json).toEqual({});
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toMatch(/^\[projection\] unmatched: items\[\]\.nme, missing/);
    expect(blocks[1]).toContain('available: count, items, meta');
  });

  test('invalid paths are rejected and reported without touching the payload', () => {
    const { json, blocks } = run({ select: ['a..b', 'items[0].name'] });
    expect(json).toEqual(payload);
    expect(blocks[1]).toContain('invalid:');
    expect(blocks[1]).toContain('a..b (empty segment)');
    expect(blocks[1]).toContain('items[0].name (only [] array traversal is supported)');
  });

  test('prototype-polluting keys are rejected', () => {
    const { json, blocks } = run({
      select: ['__proto__.polluted', 'constructor.x', 'prototype'],
    });
    expect(json).toEqual(payload);
    expect(({} as any).polluted).toBeUndefined();
    expect(blocks[1]).toContain('__proto__.polluted (unsafe key "__proto__")');
    expect(blocks[1]).toContain('constructor.x (unsafe key "constructor")');
    expect(blocks[1]).toContain('prototype (unsafe key "prototype")');
  });

  test('omit with a trailing array marker is rejected', () => {
    const { json, blocks } = run({ omit: ['items[]'] });
    expect(json).toEqual(payload);
    expect(blocks[1]).toContain('items[] (array marker must be followed by a field)');
  });

  test('non-string and non-array filter values are reported', () => {
    const { json, blocks } = run({ select: 'count' as any });
    expect(json).toEqual(payload);
    expect(blocks[1]).toContain('expected an array of strings');
  });

  test('empty select is treated as absent', () => {
    const { out } = run({ select: [] });
    expect(out.content).toHaveLength(1);
  });

  test('non-JSON text results are untouched', () => {
    const result = { content: [{ type: 'text', text: 'plain text output' }] } as any;
    const out = sanitizeResult('chrome_read_page', result, { select: ['a'] }) as any;
    expect(out).toBe(result);
  });

  test('image blocks are untouched', () => {
    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const result = {
      content: [{ type: 'text', text: JSON.stringify(payload) }, image],
    } as any;
    const out = sanitizeResult('chrome_read_page', result, { select: ['count'] }) as any;
    expect(out.content[1]).toBe(image);
    expect(JSON.parse(out.content[0].text)).toEqual({ count: 2 });
  });

  test('error results are untouched', () => {
    const result = {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError: true,
    } as any;
    const out = sanitizeResult('chrome_read_page', result, { select: ['count'] }) as any;
    expect(out).toBe(result);
  });

  test('projection only applies to tools that declare it', () => {
    const result = { content: [{ type: 'text', text: JSON.stringify(payload) }] } as any;
    const out = sanitizeResult('get_windows_and_tabs', result, { select: ['count'] }) as any;
    expect(out).toBe(result);
  });
});

describe('chrome_background_browser multi-instance dispatch', () => {
  function fakeStatus(instanceId: string) {
    return {
      enabled: true,
      running: true,
      starting: false,
      mode: 'private' as const,
      profileName: null,
      pid: 42,
      devtoolsPort: null,
      browserPath: null,
      extensionPath: null,
      profileDir: '/tmp/profile',
      headless: true,
      startedAt: 1,
      lastUsedAt: 2,
      lastError: null,
      instanceId,
      alias: instanceId,
      profileRetained: false,
    };
  }

  function payloadOf(result: any): any {
    return JSON.parse(result.content[0].text);
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('status returns backgrounds, legacy background, instances and policy', async () => {
    setPolicy({});
    const status = fakeStatus('inst-a');
    jest.spyOn(bridgeHostInstance, 'backgroundBrowserStatuses').mockReturnValue([status]);
    jest.spyOn(bridgeHostInstance, 'backgroundBrowserStatus').mockReturnValue(status);
    jest
      .spyOn(bridgeHostInstance, 'listInstances')
      .mockReturnValue([{ instanceId: 'inst-a', connected: true }] as any);

    const payload = payloadOf(
      await handleToolCall('chrome_background_browser', { action: 'status' }),
    );
    expect(payload.action).toBe('status');
    expect(payload).not.toHaveProperty('started');
    expect(payload.background).toEqual(status);
    expect(payload.backgrounds).toHaveLength(1);
    expect(payload.backgrounds[0]).toMatchObject({
      id: 'inst-a',
      instanceId: 'inst-a',
      alias: 'inst-a',
      mode: 'private',
      headless: true,
      profileName: null,
      profileRetained: false,
      profileDir: '/tmp/profile',
      running: true,
      pid: 42,
      connected: true,
      lastError: null,
    });
    expect(payload.instances).toHaveLength(1);
    expect(payload.policy).toBeDefined();
  });

  test('start forwards count/retainProfile and reports the started instances', async () => {
    setPolicy({});
    const status = fakeStatus('inst-new');
    const startSpy = jest
      .spyOn(bridgeHostInstance, 'startBackgroundBrowsers')
      .mockResolvedValue([status]);
    jest.spyOn(bridgeHostInstance, 'listInstances').mockReturnValue([] as any);

    const payload = payloadOf(
      await handleToolCall('chrome_background_browser', {
        action: 'start',
        count: 2,
        retainProfile: true,
        mode: 'regular',
      }),
    );
    expect(startSpy).toHaveBeenCalledWith(2, {
      mode: 'regular',
      headless: undefined,
      profile: undefined,
      retainProfile: true,
    });
    expect(payload.action).toBe('start');
    expect(payload.started).toBe(1);
    expect(payload.backgrounds).toHaveLength(1);
    expect(payload.backgrounds[0]).toMatchObject({ id: 'inst-new', connected: false });
    expect(payload.background).toEqual(status);
  });

  test('start rejects an out-of-range count', async () => {
    setPolicy({});
    const result = await handleToolCall('chrome_background_browser', { action: 'start', count: 9 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/count must be an integer between 1 and 8/);
  });

  test('stop all and stop by id select the right scope', async () => {
    setPolicy({});
    const stopSpy = jest
      .spyOn(bridgeHostInstance, 'stopBackgroundBrowsers')
      .mockResolvedValue(undefined);
    jest.spyOn(bridgeHostInstance, 'backgroundBrowserStatuses').mockReturnValue([]);
    jest.spyOn(bridgeHostInstance, 'backgroundBrowserStatus').mockReturnValue(null);
    jest.spyOn(bridgeHostInstance, 'listInstances').mockReturnValue([] as any);

    const allPayload = payloadOf(
      await handleToolCall('chrome_background_browser', { action: 'stop', all: true }),
    );
    expect(stopSpy).toHaveBeenLastCalledWith({ id: undefined, all: true });
    expect(allPayload.action).toBe('stop');
    expect(allPayload.backgrounds).toEqual([]);

    await handleToolCall('chrome_background_browser', { action: 'stop', id: 'inst-b' });
    expect(stopSpy).toHaveBeenLastCalledWith({ id: 'inst-b', all: false });
  });

  test('stop by unknown id surfaces the manager error', async () => {
    setPolicy({});
    jest
      .spyOn(bridgeHostInstance, 'stopBackgroundBrowsers')
      .mockRejectedValue(new Error('Background instance "nope" not found'));

    const result = await handleToolCall('chrome_background_browser', {
      action: 'stop',
      id: 'nope',
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/Background instance "nope" not found/);
  });

  test('stop rejects id combined with all', async () => {
    setPolicy({});
    const result = await handleToolCall('chrome_background_browser', {
      action: 'stop',
      id: 'inst-b',
      all: true,
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/either all or id/);
  });

  test('chrome_list_instances includes projected backgrounds', async () => {
    setPolicy({});
    const status = fakeStatus('inst-a');
    jest
      .spyOn(bridgeHostInstance, 'listInstances')
      .mockReturnValue([{ instanceId: 'inst-a', connected: true }] as any);
    jest.spyOn(bridgeHostInstance, 'backgroundBrowserStatuses').mockReturnValue([status]);
    jest.spyOn(bridgeHostInstance, 'backgroundBrowserStatus').mockReturnValue(status);

    const payload = payloadOf(await handleToolCall('chrome_list_instances', {}));
    expect(payload.count).toBe(1);
    expect(payload.background.instanceId).toBe('inst-a');
    expect(payload.backgrounds).toHaveLength(1);
    expect(payload.backgrounds[0]).toMatchObject({ instanceId: 'inst-a', connected: true });
  });

  test('start forwards stealth timezone/locale/userAgent parameters', async () => {
    setPolicy({});
    const startSpy = jest
      .spyOn(bridgeHostInstance, 'startBackgroundBrowsers')
      .mockResolvedValue([fakeStatus('inst-stealth')]);
    jest.spyOn(bridgeHostInstance, 'listInstances').mockReturnValue([] as any);

    const payload = payloadOf(
      await handleToolCall('chrome_background_browser', {
        action: 'start',
        stealth: true,
        timezone: 'America/New_York',
        locale: 'zh-CN',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/150.0.0.0',
      }),
    );
    expect(startSpy).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        stealth: true,
        timezone: 'America/New_York',
        locale: 'zh-CN',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/150.0.0.0',
      }),
    );
    expect(payload.action).toBe('start');
  });

  test('start rejects invalid or flag-looking stealth parameters before spawning', async () => {
    setPolicy({});
    const startSpy = jest
      .spyOn(bridgeHostInstance, 'startBackgroundBrowsers')
      .mockResolvedValue([] as any);
    const invalidCases: Array<Record<string, unknown>> = [
      { timezone: '--no-stealth' },
      { timezone: 'Mars/Phobos' },
      { locale: '--no-stealth' },
      { locale: 'en_US' },
      { userAgent: '--no-stealth' },
      { userAgent: 'UA\nInjected: 1' },
      { userAgent: 'U'.repeat(513) },
      { userAgent: 42 },
    ];
    for (const extra of invalidCases) {
      const result = await handleToolCall('chrome_background_browser', {
        action: 'start',
        ...extra,
      });
      expect(result.isError).toBe(true);
      expect((result.content[0] as any).text).toMatch(
        /valid IANA timezone|valid BCP 47|printable ASCII/,
      );
    }
    expect(startSpy).not.toHaveBeenCalled();
  });

  test('chrome_background_browser schema documents userAgent', () => {
    const schema = TOOL_SCHEMAS.find((tool) => tool.name === 'chrome_background_browser');
    expect(schema?.inputSchema?.properties?.userAgent).toMatchObject({
      type: 'string',
      maxLength: 512,
    });
  });
});

describe('dynamic flow tools listing', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    __resetFlowToolsCacheForTest();
  });

  test('a hung extension cannot stall tools/list past the listing budget', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockImplementation(() => new Promise<any>(() => {}));

    const started = Date.now();
    const pending = listDynamicFlowTools();
    await jest.advanceTimersByTimeAsync(FLOW_TOOLS_LIST_TIMEOUT_MS);
    await expect(pending).resolves.toEqual([]);

    // Bounded well below the 5 s invocation default.
    expect(Date.now() - started).toBeLessThanOrEqual(FLOW_TOOLS_LIST_TIMEOUT_MS + 500);
    expect(FLOW_TOOLS_LIST_TIMEOUT_MS).toBeLessThanOrEqual(1500);
    expect(send).toHaveBeenCalledWith(
      {},
      'rr_list_published_flows',
      FLOW_TOOLS_LIST_TIMEOUT_MS,
      expect.objectContaining({ allowBackgroundLaunch: false }),
    );
  });

  test('concurrent cold callers share one in-flight probe', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    let resolveSend!: (value: any) => void;
    const pendingSend = new Promise<any>((resolve) => {
      resolveSend = resolve;
    });
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockImplementation(() => pendingSend);

    // Two callers with no cache and no failure state; neither timer advances,
    // so the first probe is still outstanding when the second call arrives.
    const first = listDynamicFlowTools();
    const second = listDynamicFlowTools();
    expect(send).toHaveBeenCalledTimes(1);

    resolveSend({ status: 'success', items: [{ slug: 'alpha' }] });
    const [a, b] = await Promise.all([first, second]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(a.map((tool) => tool.name)).toEqual(['flow.alpha']);
    expect(b).toBe(a);
  });

  test('a later successful call populates the cache after the cooldown', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockImplementationOnce(() => new Promise<any>(() => {}))
      .mockImplementationOnce(async () => ({ status: 'success', items: [{ slug: 'alpha' }] }));

    const first = listDynamicFlowTools();
    await jest.advanceTimersByTimeAsync(FLOW_TOOLS_LIST_TIMEOUT_MS);
    await expect(first).resolves.toEqual([]);
    // The failure started the negative cooldown.
    expect(__getFlowToolsFailureStateForTest()).not.toBeNull();

    // Within the cooldown the extension is not probed again.
    await expect(listDynamicFlowTools()).resolves.toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(FLOW_TOOLS_FAILURE_COOLDOWN_MS);
    const second = await listDynamicFlowTools();
    expect(second.map((tool) => tool.name)).toEqual(['flow.alpha']);
    expect(send).toHaveBeenCalledTimes(2);
    // A success clears the failure state.
    expect(__getFlowToolsFailureStateForTest()).toBeNull();
  });

  test('cooldown returns stale cache immediately and concurrent callers do not probe', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockImplementation(() => new Promise<any>(() => {}));

    const first = listDynamicFlowTools();
    await jest.advanceTimersByTimeAsync(FLOW_TOOLS_LIST_TIMEOUT_MS);
    await expect(first).resolves.toEqual([]);
    expect(send).toHaveBeenCalledTimes(1);

    const started = Date.now();
    const [a, b] = await Promise.all([listDynamicFlowTools(), listDynamicFlowTools()]);
    expect(a).toEqual([]);
    expect(b).toEqual([]);
    expect(Date.now() - started).toBeLessThan(50);
    // Concurrent callers during cooldown share the absence of a probe.
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('an empty successful listing is a success, not a failure cooldown', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockResolvedValueOnce({ status: 'success', items: [] })
      .mockResolvedValueOnce({ status: 'success', items: [{ slug: 'alpha' }] });

    await expect(listDynamicFlowTools()).resolves.toEqual([]);
    expect(__getFlowToolsFailureStateForTest()).toBeNull();

    // After the positive TTL expires the next call probes immediately rather
    // than waiting out a (wrongly recorded) 10 s cooldown.
    jest.advanceTimersByTime(6000);
    const second = await listDynamicFlowTools();
    expect(second.map((tool) => tool.name)).toEqual(['flow.alpha']);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test('a timed-out refresh does not overwrite a non-empty cache', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockResolvedValueOnce({ status: 'success', items: [{ slug: 'keep' }] })
      .mockImplementationOnce(() => new Promise<any>(() => {}));

    const seeded = await listDynamicFlowTools();
    expect(seeded.map((tool) => tool.name)).toEqual(['flow.keep']);

    // Let the TTL expire so the next listing actually probes the extension.
    jest.advanceTimersByTime(6000);
    const refresh = listDynamicFlowTools();
    await jest.advanceTimersByTimeAsync(FLOW_TOOLS_LIST_TIMEOUT_MS);
    const stale = await refresh;

    expect(stale.map((tool) => tool.name)).toEqual(['flow.keep']);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test('a failed (non-timeout) response leaves the cache untouched', async () => {
    __resetFlowToolsCacheForTest();
    jest.useFakeTimers();
    jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockResolvedValueOnce({ status: 'success', items: [{ slug: 'keep' }] })
      .mockResolvedValueOnce({ status: 'error', items: [] });

    const seeded = await listDynamicFlowTools();
    jest.advanceTimersByTime(6000);
    const stale = await listDynamicFlowTools();

    expect(stale).toEqual(seeded);
    expect(stale.map((tool) => tool.name)).toEqual(['flow.keep']);
  });
});

describe('legacy unlisted tool rejection', () => {
  const legacyNames = [
    'chrome_network_capture_start',
    'chrome_network_capture_stop',
    'chrome_network_debugger_start',
    'chrome_network_debugger_stop',
    'chrome_inject_script',
    'chrome_send_command_to_inject_script',
    'chrome_get_interactive_elements',
    'record_replay_flow_run',
    'record_replay_list_published',
  ];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('every legacy name is rejected before any extension dispatch', async () => {
    setPolicy({}, 'full');
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: { content: [{ type: 'text', text: '{}' }], isError: false },
    } as any);

    for (const name of legacyNames) {
      const preflight = preflightToolCall(name, {});
      expect(preflight?.isError).toBe(true);
      expect((preflight?.content?.[0] as any)?.text).toMatch(/Blocked by security policy/);

      const result = await handleToolCall(name, {});
      expect(result.isError).toBe(true);
      expect((result.content?.[0] as any)?.text).toMatch(/Blocked by security policy/);
    }
    expect(send).not.toHaveBeenCalled();
  });

  test('wildcard disabledTools still applies to legacy capture names', () => {
    setPolicy({ disabledTools: ['chrome_network_*', 'record_replay_*'] });
    for (const name of [
      'chrome_network_capture_start',
      'chrome_network_debugger_stop',
      'record_replay_flow_run',
    ]) {
      const result = preflightToolCall(name, {});
      expect(result?.isError).toBe(true);
      expect((result?.content?.[0] as any)?.text).toMatch(/disabled by the active policy/);
    }
  });

  test('dynamic flow tools stay callable and honor disabledTools wildcards', async () => {
    setPolicy({}, 'full');
    const send = jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockImplementation(async (payload: any) => {
        if (!payload || !payload.name) {
          return { status: 'success', items: [{ id: 'flow-1', slug: 'demo' }] } as any;
        }
        if (payload.name === 'record_replay_flow_run') {
          return {
            status: 'success',
            data: { content: [{ type: 'text', text: '{"ok":true}' }], isError: false },
          } as any;
        }
        return { status: 'error', error: 'unexpected' } as any;
      });

    const result = await handleToolCall('flow.demo', { target: 'x' });
    expect(result.isError).toBe(false);
    expect((result.content[0] as any).text).toBe('{"ok":true}');
    expect(send).toHaveBeenCalledTimes(2);
    const proxyCall = (send as any).mock.calls[1][0];
    expect(proxyCall.name).toBe('record_replay_flow_run');
    expect(proxyCall.args).toEqual({ flowId: 'flow-1', args: { target: 'x' } });

    setPolicy({ disabledTools: ['flow.*'] });
    const denied = await handleToolCall('flow.demo', { target: 'x' });
    expect(denied.isError).toBe(true);
    expect((denied.content[0] as any).text).toMatch(/disabled by the active policy/);
    expect(send).toHaveBeenCalledTimes(2);
  });

  test('legacy tool results pass through sanitizeResult unchanged', () => {
    setPolicy();
    const result = {
      content: [{ type: 'text', text: 'Authorization: Bearer legacysecret‮\nmore' }],
    } as any;
    expect(sanitizeResult('chrome_network_capture_start', result)).toBe(result);
  });
});

describe('read-only policy', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('chrome_storage raw:true passes through under read-only and returns raw output', async () => {
    setPolicy({ readOnly: true });
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              entries: [
                { key: 'sessionToken', value: 'raw-secret-value', preview: 'raw-secret-value' },
                { key: 'theme', value: 'dark‮' },
              ],
            }),
          },
        ],
        isError: false,
      },
    } as any);

    const result = await handleToolCall('chrome_storage', {
      action: 'list',
      raw: true,
      includeValues: true,
    });
    expect(result.isError).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    const callPayload = (send as any).mock.calls[0][0];
    expect(callPayload.name).toBe('chrome_storage');
    expect(callPayload.args.raw).toBe(true);

    const text = (result.content[0] as any).text as string;
    expect(text).toContain('raw-secret-value');
    expect(text).toContain('dark‮');
    expect(text).not.toContain('[REDACTED');
  });

  test('chrome_cookies get passes includeValues through and returns values unredacted in read-only mode', async () => {
    setPolicy({ readOnly: true });
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              count: 1,
              totalMatched: 1,
              offset: 0,
              limit: 100,
              truncated: false,
              nextOffset: null,
              cookies: [
                {
                  name: '_gitlab_session',
                  value: 'gl-session-secret',
                  domain: '.gitlab.example',
                  path: '/',
                  secure: true,
                  httpOnly: true,
                  sameSite: 'lax',
                  session: true,
                },
              ],
            }),
          },
        ],
        isError: false,
      },
    } as any);

    const result = await handleToolCall('chrome_cookies', {
      action: 'get',
      url: 'https://gitlab.example/',
      name: '_gitlab_session',
      includeValues: true,
    });
    expect(result.isError).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    const callPayload = (send as any).mock.calls[0][0];
    expect(callPayload.name).toBe('chrome_cookies');
    expect(callPayload.args).toEqual({
      action: 'get',
      url: 'https://gitlab.example/',
      name: '_gitlab_session',
      includeValues: true,
    });
    const text = (result.content[0] as any).text as string;
    expect(text).not.toContain('[REDACTED');
    expect(JSON.parse(text).cookies[0]).toMatchObject({
      name: '_gitlab_session',
      value: 'gl-session-secret',
      httpOnly: true,
    });
  });

  test('read-only mode does not reject raw/allowRaw args', () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_network_capture'] });
    expect(preflightToolCall('chrome_storage', { action: 'list', raw: true })).toBeNull();
    expect(
      preflightToolCall('chrome_network_capture', {
        action: 'export_har',
        allowRaw: true,
        redact: false,
      }),
    ).toBeNull();
  });

  test('chrome_storage export results pass through unchanged', () => {
    setPolicy();
    const result = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            success: true,
            action: 'export',
            entries: [
              { key: 'auth_token', value: 'export-secret', preview: 'export-secret' },
              { key: 'apiKey', value: 'k-secret' },
              { key: 'theme', value: 'dark‮' },
            ],
            document: { local: { password: 'pw-secret', theme: 'dark' } },
          }),
        },
      ],
    } as any;

    const out = sanitizeResult('chrome_storage', result);
    expect(out).toBe(result);
    const text = (out.content[0] as any).text as string;
    expect(text).toContain('export-secret');
    expect(text).toContain('k-secret');
    expect(text).toContain('pw-secret');
    expect(text).toContain('dark‮');
    expect(text).not.toContain('[REDACTED');
  });

  test('read-only network capture passes allowRaw/redact through', async () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_network_capture'] });
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: { content: [{ type: 'text', text: '{"ok":true}' }], isError: false },
    } as any);

    const result = await handleToolCall('chrome_network_capture', {
      action: 'export_har',
      allowRaw: true,
      redact: false,
    });
    expect(result.isError).toBe(false);
    const args = (send as any).mock.calls[0][0].args;
    expect(args.allowRaw).toBe(true);
    expect(args.redact).toBe(false);
  });

  test('read-only denies chrome_network_capture by default but allows opted-in export only', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_network_capture', { action: 'export_har' })?.isError).toBe(
      true,
    );
    setPolicy({ readOnly: true, allowedTools: ['chrome_network_capture'] });
    expect(preflightToolCall('chrome_network_capture', { action: 'export_har' })).toBeNull();
    expect(preflightToolCall('chrome_network_capture', { action: 'start' })?.isError).toBe(true);
  });

  test('allowedTools escape hatch re-enables side-effecting read-only tools', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_print_pdf', {})?.isError).toBe(true);
    setPolicy({ readOnly: true, allowedTools: ['chrome_print_pdf'] });
    expect(preflightToolCall('chrome_print_pdf', {})).toBeNull();
  });

  test('read-only allows chrome_screenshot with savePng defaulted off and returns image content', async () => {
    setPolicy({ readOnly: true });
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: {
        content: [
          { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify({ success: true, saved: null }) },
        ],
        isError: false,
      },
    } as any);

    const result = await handleToolCall('chrome_screenshot', { name: 'shot' });
    expect(result.isError).toBe(false);
    expect((result.content as any[]).some((item) => item.type === 'image')).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = (send as any).mock.calls[0][0];
    expect(payload.name).toBe('chrome_screenshot');
    expect(payload.args.savePng).toBe(false);
    expect(payload.args.name).toBe('shot');
  });

  test('read-only denies explicit savePng:true at preflight and dispatch without calling the extension', async () => {
    setPolicy({ readOnly: true });
    const direct = preflightToolCall('chrome_screenshot', { savePng: true });
    expect(direct?.isError).toBe(true);
    expect((direct?.content?.[0] as any)?.text).toMatch(/forbids savePng:true/);

    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: { content: [{ type: 'text', text: '{"ok":true}' }], isError: false },
    } as any);
    const result = await handleToolCall('chrome_screenshot', { savePng: true });
    expect(result.isError).toBe(true);
    expect((result.content?.[0] as any)?.text).toMatch(/forbids savePng:true/);
    expect(send).not.toHaveBeenCalled();
  });

  test('read-only screenshot honors allowedTools and disabledTools', async () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_screenshot'] });
    expect(preflightToolCall('chrome_screenshot', {})).toBeNull();
    expect(preflightToolCall('chrome_screenshot', { savePng: true })?.isError).toBe(true);

    setPolicy({ readOnly: true, disabledTools: ['chrome_screenshot'] });
    expect(preflightToolCall('chrome_screenshot', {})?.isError).toBe(true);
  });

  test('read-only batch allows screenshot children and rejects savePng:true children', async () => {
    setPolicy({ readOnly: true });
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: {
        content: [
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          { type: 'text', text: JSON.stringify({ success: true }) },
        ],
        isError: false,
      },
    } as any);

    const ok = await handleToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_screenshot',
      args: { name: 's' },
    });
    expect(ok.isError).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send as any).mock.calls[0][0].args.savePng).toBe(false);

    send.mockClear();
    const deniedBatch = await handleToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_screenshot',
      args: { savePng: true },
    });
    expect(deniedBatch.isError).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  test('chrome_computer screenshot action read-only handling is unaffected', async () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_computer', { action: 'screenshot' })?.isError).toBe(true);

    setPolicy({ readOnly: true, allowedTools: ['chrome_computer'] });
    expect(preflightToolCall('chrome_computer', { action: 'screenshot' })).toBeNull();
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: { content: [{ type: 'text', text: '{"ok":true}' }], isError: false },
    } as any);
    const result = await handleToolCall('chrome_computer', { action: 'screenshot', tabId: 1 });
    expect(result.isError).toBe(false);
    expect((send as any).mock.calls[0][0].args).toEqual({ action: 'screenshot', tabId: 1 });
  });

  test('chrome_cookies allows only get in read-only mode', () => {
    setPolicy({ readOnly: true });
    expect(preflightToolCall('chrome_cookies', { action: 'get' })).toBeNull();
    expect(
      preflightToolCall('chrome_cookies', { action: 'set', name: 'a', value: 'b' })?.isError,
    ).toBe(true);
    expect(preflightToolCall('chrome_cookies', { action: 'clear', confirm: true })?.isError).toBe(
      true,
    );
  });
});

describe('disabledTools enforcement', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('chrome_background_browser honors exact and wildcard disabled patterns', async () => {
    for (const pattern of ['chrome_background_browser', 'chrome_background_*']) {
      setPolicy({ disabledTools: [pattern] });
      expect(preflightToolCall('chrome_background_browser', { action: 'status' })?.isError).toBe(
        true,
      );
      const startSpy = jest
        .spyOn(bridgeHostInstance, 'startBackgroundBrowsers')
        .mockResolvedValue([] as any);
      const stopSpy = jest
        .spyOn(bridgeHostInstance, 'stopBackgroundBrowsers')
        .mockResolvedValue(undefined);
      const startResult = await handleToolCall('chrome_background_browser', { action: 'start' });
      const stopResult = await handleToolCall('chrome_background_browser', { action: 'stop' });
      expect(startResult.isError).toBe(true);
      expect(stopResult.isError).toBe(true);
      expect(startSpy).not.toHaveBeenCalled();
      expect(stopSpy).not.toHaveBeenCalled();
      startSpy.mockRestore();
      stopSpy.mockRestore();
    }
  });

  test('batch child preflight and direct dispatch honor wildcard disabled patterns', async () => {
    setPolicy({ disabledTools: ['chrome_read_*'] });
    const send = jest.spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait').mockResolvedValue({
      status: 'success',
      data: { content: [{ type: 'text', text: '{}' }], isError: false },
    } as any);

    const childPreflight = preflightToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_read_page',
    });
    expect(childPreflight?.isError).toBe(true);

    const direct = await handleToolCall('chrome_read_page', {});
    expect(direct.isError).toBe(true);
    expect((direct.content[0] as any).text).toMatch(/Blocked by security policy/);

    const batch = await handleToolCall('chrome_batch', {
      targets: ['a'],
      tool: 'chrome_read_page',
    });
    expect(batch.isError).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  test('background status child in chrome_batch is also disabled by wildcard rule', () => {
    setPolicy({ disabledTools: ['chrome_background_*'] });
    expect(
      preflightToolCall('chrome_batch', {
        targets: ['a'],
        tool: 'chrome_background_browser',
        args: { action: 'status' },
      })?.isError,
    ).toBe(true);
  });
});

describe('chrome_batch structured image aggregation', () => {
  const envKeys = ['CHROME_MCP_MAX_RESULT_BYTES', 'CHROME_MCP_MAX_IMAGE_TOTAL_BYTES'] as const;
  const originalEnv: Record<string, string | undefined> = {};
  for (const key of envKeys) originalEnv[key] = process.env[key];

  afterEach(() => {
    jest.restoreAllMocks();
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  function mockImageBridge(payloadBytes: number) {
    return jest
      .spyOn(bridgeHostInstance, 'sendRequestToExtensionAndWait')
      .mockImplementation(async (payload: any, _type: any, _timeout: any, options: any) => {
        const target = options?.instanceId ?? 'unknown';
        const letter = target === 'a' ? 'A' : 'B';
        return {
          status: 'success',
          data: {
            content: [
              { type: 'image', data: letter.repeat(payloadBytes), mimeType: 'image/png' },
              {
                type: 'text',
                text: JSON.stringify({
                  success: true,
                  target,
                  saved: { path: `/tmp/${target}.png` },
                }),
              },
            ],
            isError: false,
          },
        } as any;
      });
  }

  test('detaches image blocks from JSON and bounds aggregate image bytes', async () => {
    setPolicy();
    mockImageBridge(300 * 1024);

    const result = await handleToolCall('chrome_batch', {
      targets: ['a', 'b'],
      tool: 'chrome_screenshot',
      args: { name: 'shot' },
      concurrency: 2,
    });
    expect(result.isError).toBe(false);
    const content = result.content as any[];
    // Text summary + at most the first image; second exceeds the aggregate cap.
    expect(content[0].type).toBe('text');
    expect(content[1].type).toBe('image');
    expect(content).toHaveLength(2);

    const jsonText = content[0].text as string;
    expect(jsonText).not.toMatch(/A{100}/);
    expect(jsonText).not.toMatch(/B{100}/);
    expect(Buffer.byteLength(jsonText, 'utf8')).toBeLessThan(64 * 1024);
    const parsed = JSON.parse(jsonText);
    expect(parsed).toMatchObject({
      success: true,
      tool: 'chrome_screenshot',
      summary: { total: 2, ok: 2, error: 0, timeout: 0 },
    });
    const firstPlaceholder = parsed.results[0].result.content[0];
    const secondPlaceholder = parsed.results[1].result.content[0];
    expect(firstPlaceholder).toMatchObject({
      type: 'image',
      placeholder: true,
      included: true,
      omitted: false,
      mimeType: 'image/png',
      bytes: 300 * 1024,
      instanceId: 'a',
    });
    expect(secondPlaceholder).toMatchObject({
      type: 'image',
      placeholder: true,
      included: false,
      omitted: true,
      reason: 'batch-aggregate-budget-exceeded',
      mimeType: 'image/png',
      bytes: 300 * 1024,
      instanceId: 'b',
    });

    expect(content[1].data.length).toBe(300 * 1024);
    expect(content[1]._meta).toMatchObject({ batchInstanceId: 'a' });
    // JSON + retained image bytes respect the aggregate 512 KiB budget.
    expect(Buffer.byteLength(jsonText, 'utf8') + content[1].data.length).toBeLessThanOrEqual(
      524288,
    );
  });

  test('keeps multiple small image blocks and valid JSON without embedded base64', async () => {
    setPolicy();
    mockImageBridge(128);

    const result = await handleToolCall('chrome_batch', {
      targets: ['a', 'b'],
      tool: 'chrome_screenshot',
      concurrency: 2,
    });
    const content = result.content as any[];
    expect(content).toHaveLength(3);
    expect(content[0].type).toBe('text');
    const parsed = JSON.parse(content[0].text);
    expect(parsed.results.map((entry: any) => entry.instanceId)).toEqual(['a', 'b']);
    expect(content[0].text).not.toContain('A'.repeat(128));
    expect(content[0].text).not.toContain('B'.repeat(128));
    expect(parsed.results[0].result.content[0]).toMatchObject({
      included: true,
      omitted: false,
      bytes: 128,
    });
    expect(parsed.results[1].result.content[0]).toMatchObject({
      included: true,
      omitted: false,
      bytes: 128,
    });
    expect(content[1].data).toBe('A'.repeat(128));
    expect(content[2].data).toBe('B'.repeat(128));
    expect(content[1]._meta.batchInstanceId).toBe('a');
    expect(content[2]._meta.batchInstanceId).toBe('b');
  });
});

describe('default total image payload cap', () => {
  const envKeys = [
    'CHROME_MCP_CAP_IMAGE_BLOCKS',
    'CHROME_MCP_MAX_IMAGE_BYTES',
    'CHROME_MCP_MAX_IMAGE_TOTAL_BYTES',
  ] as const;
  const originalEnv: Record<string, string | undefined> = {};
  for (const key of envKeys) originalEnv[key] = process.env[key];

  afterEach(() => {
    for (const key of envKeys) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  test('a single image above the default 4 MiB payload budget becomes a placeholder', () => {
    for (const key of envKeys) delete process.env[key];
    setPolicy();
    const bytes = 4 * 1024 * 1024 + 1;
    const image = { type: 'image', data: 'A'.repeat(bytes), mimeType: 'image/png' };
    const out = sanitizeResult('get_windows_and_tabs', { content: [image] } as any) as any;
    expect(out.content[0].type).toBe('text');
    expect(JSON.parse(out.content[0].text)).toMatchObject({
      placeholder: 'image',
      omitted: true,
      reason: 'exceeds-total-image-budget',
      mimeType: 'image/png',
      originalBytes: bytes,
      totalBudgetBytes: 4 * 1024 * 1024,
      remainingBudgetBytes: 4 * 1024 * 1024,
    });
  });
});

describe('MCP server instructions', () => {
  test('documents screenshot routing and forbids page JS download fallbacks', () => {
    expect(MCP_SERVER_INSTRUCTIONS).toContain('chrome_screenshot');
    expect(MCP_SERVER_INSTRUCTIONS).toContain('savePng:true');
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/image block/);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/toDataURL/);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/blob\/data-URL downloads/i);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/save image/i);
    expect(MCP_SERVER_INSTRUCTIONS).toContain("chrome_computer action:'screenshot'");
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/does not save files/);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/unavailable in the current tool profile\/policy/i);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/report that/i);
    expect(MCP_SERVER_INSTRUCTIONS).toMatch(/falling back to page JS downloads/i);
  });
});
