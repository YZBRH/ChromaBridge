import { afterEach, describe, expect, test } from '@jest/globals';
import {
  RECORD_REPLAY_FLOW_RUN_INPUT_SCHEMA,
  RECORD_REPLAY_FLOW_RUN_OPTION_DEFAULTS,
  TOOL_SCHEMAS,
} from 'chromabridge-shared';
import {
  DYNAMIC_FLOW_LIMITS,
  buildDynamicFlowTools,
  collectToolsForList,
  configureTools,
  sanitizeResult,
} from './register-tools';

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

const envSnapshot = { ...process.env };
afterEach(() => {
  process.env = { ...envSnapshot };
  setPolicy();
});

function toolsBytes(tools: unknown[]): number {
  return Buffer.byteLength(JSON.stringify({ tools }), 'utf8');
}

/** Structural skeleton: names, types, enums, defaults, required and hints. */
function schemaSkeleton(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  if (schema.type !== undefined) out.type = schema.type;
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  if (Object.prototype.hasOwnProperty.call(schema, 'default')) out.default = schema.default;
  if (Array.isArray(schema.required)) out.required = schema.required;
  if (schema.additionalProperties !== undefined)
    out.additionalProperties = schema.additionalProperties;
  if (schema.items) out.items = schemaSkeleton(schema.items);
  if (Array.isArray(schema.oneOf)) out.oneOf = schema.oneOf.map(schemaSkeleton);
  if (schema.properties) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([name, prop]) => [name, schemaSkeleton(prop)]),
    );
  }
  return out;
}

function collectPropertyDescriptions(predicate: (name: string) => boolean): string[] {
  const found: string[] = [];
  const walk = (node: any): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node.properties) {
      for (const [name, prop] of Object.entries(node.properties)) {
        if (predicate(name) && prop && typeof prop === 'object') {
          const desc = (prop as any).description;
          if (typeof desc === 'string') found.push(desc);
        }
        walk(prop);
      }
    }
    if (node.items) walk(node.items);
    if (Array.isArray(node.oneOf)) node.oneOf.forEach(walk);
  };
  for (const tool of TOOL_SCHEMAS) walk(tool.inputSchema);
  return found;
}

describe('tool schema structural snapshot', () => {
  test('every exposed tool keeps its names, skeleton and safety hints', async () => {
    setPolicy({}, 'full');
    const tools = await collectToolsForList('full', async () => []);
    const snapshot = tools.map((tool) => ({
      name: tool.name,
      annotations: tool.annotations,
      inputSchema: schemaSkeleton(tool.inputSchema),
    }));
    expect(snapshot).toMatchSnapshot();
  });

  test('annotations keep safety hints but drop display-only titles', async () => {
    setPolicy({}, 'full');
    const tools = await collectToolsForList('full', async () => []);
    for (const tool of tools) {
      if (tool.annotations) {
        expect(tool.annotations).not.toHaveProperty('title');
        expect(tool.annotations).toHaveProperty('readOnlyHint');
        expect(tool.annotations).toHaveProperty('destructiveHint');
        expect(tool.annotations).toHaveProperty('idempotentHint');
        expect(tool.annotations).toHaveProperty('openWorldHint');
      }
    }
  });

  test('no empty required arrays remain', () => {
    const walk = (node: any): void => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (Array.isArray(node.required)) expect(node.required.length).toBeGreaterThan(0);
      Object.values(node).forEach(walk);
    };
    for (const tool of TOOL_SCHEMAS) walk(tool.inputSchema);
  });
});

describe('tools/list byte budgets', () => {
  test('minimal, core and full stay within compact budgets', async () => {
    setPolicy({}, 'full');
    const minimal = await collectToolsForList('minimal', async () => []);
    const core = await collectToolsForList('core', async () => []);
    const full = await collectToolsForList('full', async () => []);
    expect(toolsBytes(minimal)).toBeLessThanOrEqual(14 * 1024);
    // Core includes the 3 debugger flow tools; full exposes all 57 tools.
    expect(toolsBytes(core)).toBeLessThanOrEqual(38 * 1024);
    expect(toolsBytes(full)).toBeLessThanOrEqual(78 * 1024);
    // Sanity: profiles are nested subsets.
    expect(minimal.length).toBeLessThan(core.length);
    expect(core.length).toBeLessThan(full.length);
  });

  test('tool descriptions stay within the 6 KiB budget', () => {
    const total = TOOL_SCHEMAS.reduce(
      (sum, tool) => sum + Buffer.byteLength(tool.description ?? ''),
      0,
    );
    expect(total).toBeLessThanOrEqual(6 * 1024);
    for (const tool of TOOL_SCHEMAS) {
      expect(tool.description ?? '').not.toHaveLength(0);
      expect(Buffer.byteLength(tool.description ?? '')).toBeLessThanOrEqual(320);
    }
  });

  test('instanceId is one short line', async () => {
    setPolicy({}, 'full');
    const tools = await collectToolsForList('full', async () => []);
    const withInstance = tools.find((tool) => tool.inputSchema?.properties?.instanceId) as any;
    expect(withInstance).toBeDefined();
    const description = withInstance.inputSchema.properties.instanceId.description as string;
    expect(Buffer.byteLength(description)).toBeLessThanOrEqual(90);
    expect(description).not.toContain('\n');
  });
});

describe('critical descriptions and canonical property strings', () => {
  const byName = new Map(TOOL_SCHEMAS.map((tool) => [tool.name, tool]));

  test('warnings survive the rewrite', () => {
    expect(byName.get('chrome_read_page')?.description).toMatch(/refs/i);
    expect(byName.get('chrome_computer')?.description).toMatch(/cursor/i);
    expect(byName.get('chrome_navigate')?.description).toMatch(/silent/i);
    expect(byName.get('chrome_navigate')?.description).toMatch(/takeover/i);
    for (const name of [
      'chrome_close_tabs',
      'chrome_cookies',
      'chrome_bookmark_delete',
      'chrome_element_markers',
      'chrome_user_scripts',
    ]) {
      expect(byName.get(name)?.description).toMatch(/destructive/i);
    }
    expect(byName.get('chrome_proxy')?.description).toMatch(/origin rules/i);
  });

  test('repeated properties use canonical descriptions', () => {
    expect(new Set(collectPropertyDescriptions((name) => name === 'tabId')).size).toBe(1);
    expect(new Set(collectPropertyDescriptions((name) => name === 'frameId')).size).toBe(1);
    expect(new Set(collectPropertyDescriptions((name) => name === 'background')).size).toBe(1);
    expect(new Set(collectPropertyDescriptions((name) => name === 'takeover')).size).toBe(1);
    expect(new Set(collectPropertyDescriptions((name) => name === 'selectorType')).size).toBe(1);
    // windowId has one intentional exception (chrome_window targets a window,
    // not the window used to pick a tab).
    expect(new Set(collectPropertyDescriptions((name) => name === 'windowId')).size).toBe(2);
  });
});

describe('new optional parameters', () => {
  function prop(tool: string, name: string): any {
    return (TOOL_SCHEMAS.find((entry) => entry.name === tool) as any).inputSchema.properties[name];
  }

  test('schemas advertise the new optional parameters with defaults', () => {
    expect(prop('chrome_screenshot', 'includeTextBase64')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_screenshot', 'annotate')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_screenshot', 'savePng')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_screenshot', 'savePng').description).toMatch(/opt-in/i);
    expect(prop('chrome_read_page', 'maxLines')).toMatchObject({ type: 'number', default: 300 });
    expect(prop('chrome_read_page', 'offset')).toMatchObject({ type: 'number', default: 0 });
    expect(prop('chrome_read_page', 'full')).toMatchObject({ type: 'boolean', default: false });
    expect(prop('chrome_get_web_content', 'maxChars')).toMatchObject({
      type: 'number',
      default: 20000,
    });
    expect(prop('chrome_get_web_content', 'maxHtmlChars')).toMatchObject({
      type: 'number',
      default: 200000,
    });
    expect(prop('chrome_get_web_content', 'offset')).toMatchObject({ type: 'number', default: 0 });
    expect(prop('chrome_get_web_content', 'full')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_console', 'includeRawArgs')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_console', 'includeStack')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_console', 'maxTextChars')).toMatchObject({
      type: 'number',
      default: 16000,
    });
    expect(prop('chrome_network_capture', 'maxBodyBytes')).toMatchObject({
      type: 'number',
      default: 8192,
    });
    expect(prop('chrome_network_capture', 'maxTotalBytes')).toMatchObject({
      type: 'number',
      default: 262144,
    });
    expect(prop('chrome_network_capture', 'fullBodies')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_network_request', 'maxResponseBytes')).toMatchObject({
      type: 'number',
      default: 65536,
    });
    expect(prop('chrome_network_request', 'fullResponse')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_cookies', 'details')).toMatchObject({ type: 'boolean', default: false });
    expect(prop('chrome_cookies', 'includeValues')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_cookies', 'limit')).toMatchObject({ type: 'number', default: 100 });
    expect(prop('chrome_cookies', 'offset')).toMatchObject({ type: 'number', default: 0 });
    expect(prop('chrome_detect_tech', 'detail')).toMatchObject({
      type: 'string',
      enum: ['summary', 'full'],
      default: 'summary',
    });
    expect(prop('chrome_proxy', 'includeSettings')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('get_windows_and_tabs', 'limit')).toMatchObject({ type: 'number', default: 100 });
    expect(prop('get_windows_and_tabs', 'includeTitles')).toMatchObject({
      type: 'boolean',
      default: true,
    });
    expect(prop('get_windows_and_tabs', 'full')).toMatchObject({ type: 'boolean', default: false });
    expect(prop('chrome_get_css_styles', 'includeRuleProperties')).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(prop('chrome_get_css_styles', 'maxRules')).toMatchObject({
      type: 'number',
      default: 20,
    });
    // `full` was advertised but never read by these two handlers, so the
    // schema no longer advertises it.
    expect(prop('chrome_list_instances', 'full')).toBeUndefined();
    expect(prop('chrome_background_browser', 'full')).toBeUndefined();
    // maxNodes has no machine default: snapshot defaults to 2000 while focus
    // defaults to 200 with a cap of 1000, so one default cannot describe both.
    expect(prop('chrome_page_audit', 'maxNodes')).toMatchObject({ type: 'number' });
    expect(prop('chrome_page_audit', 'maxNodes').default).toBeUndefined();
    // Existing cookie fields are preserved.
    expect(prop('chrome_cookies', 'action').enum).toEqual(['get', 'set', 'remove', 'clear']);
    expect(prop('chrome_cookies', 'sameSite').enum).toEqual([
      'no_restriction',
      'lax',
      'strict',
      'unspecified',
    ]);
  });

  test('enhancedRendering is flattened without losing runtime shape', () => {
    const enhanced = prop('chrome_gif_recorder', 'enhancedRendering');
    expect(enhanced.oneOf).toEqual([
      { type: 'boolean' },
      { type: 'object', additionalProperties: true },
    ]);
    expect(enhanced.description).toBe(
      'Overlay options; true = defaults. Fields: clickIndicators, dragPaths, labels, durationMs.',
    );
    expect(enhanced.properties).toBeUndefined();
  });

  test('generic record_replay_flow_run schema advertises failure screenshots', () => {
    expect(RECORD_REPLAY_FLOW_RUN_INPUT_SCHEMA.properties.includeFailureScreenshot).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(RECORD_REPLAY_FLOW_RUN_INPUT_SCHEMA.required).toEqual(['flowId']);
  });

  test('frameId is advertised only on tools that route it and descriptions match runtime', () => {
    for (const tool of [
      'chrome_read_page',
      'chrome_javascript',
      'chrome_computer',
      'chrome_hover',
      'chrome_upload_file',
    ]) {
      expect(prop(tool, 'frameId')).toEqual({ type: 'number', description: 'Frame ID.' });
    }
    // Screenshot captures the tab surface and cannot target a frame.
    expect(prop('chrome_screenshot', 'frameId')).toBeUndefined();
    // Runtime defaults to jpeg when storeBase64 is true (its default).
    expect(prop('chrome_screenshot', 'format').default).toBeUndefined();
    expect(prop('chrome_screenshot', 'format').description).toMatch(/jpeg/i);
    // insightName is used by the native analyzer, not informational-only.
    expect(prop('performance_analyze_insight', 'insightName').description).toMatch(/lcp/i);
    expect(prop('performance_analyze_insight', 'insightName').description).not.toMatch(
      /informational only/i,
    );
  });
});

describe('policy pruning in tools/list', () => {
  test('read-only mode keeps safe tools and advertises only allowed actions', async () => {
    setPolicy({ readOnly: true });
    const tools = await collectToolsForList('full', async () => []);
    const names = new Set(tools.map((tool) => tool.name));

    // Safe reads and mixed tools with read-only actions stay visible.
    expect(names.has('chrome_read_page')).toBe(true);
    expect(names.has('get_windows_and_tabs')).toBe(true);
    expect(names.has('chrome_list_instances')).toBe(true);
    expect(names.has('chrome_user_scripts')).toBe(true);
    expect(names.has('chrome_http_rules')).toBe(true);
    expect(names.has('chrome_background_browser')).toBe(true);
    expect(names.has('chrome_page_audit')).toBe(true);
    // chrome_cookies now exposes its read-only get action by default.
    expect(names.has('chrome_cookies')).toBe(true);
    // Screenshots return an image block and are read-only safe unless savePng:true.
    expect(names.has('chrome_screenshot')).toBe(true);
    // Side-effecting tools are hidden unless explicitly allowed.
    expect(names.has('chrome_print_pdf')).toBe(false);
    expect(names.has('chrome_network_capture')).toBe(false);
    expect(names.has('performance_start_trace')).toBe(false);
    expect(names.has('performance_stop_trace')).toBe(false);
    expect(names.has('performance_analyze_insight')).toBe(false);

    // Mutating-only tools are hidden.
    expect(names.has('chrome_navigate')).toBe(false);
    expect(names.has('chrome_javascript')).toBe(false);
    expect(names.has('chrome_close_tabs')).toBe(false);

    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    const background = byName.get('chrome_background_browser') as any;
    expect(background.inputSchema.properties.action.enum).toEqual(['status']);
    expect(background.inputSchema.properties.action.default).toBe('status');
    const scripts = byName.get('chrome_user_scripts') as any;
    expect(scripts.inputSchema.properties.action.enum).toEqual(['status', 'list', 'get', 'export']);
    const userAgent = byName.get('chrome_user_agent') as any;
    expect(userAgent.inputSchema.properties.action.enum).toEqual(['get', 'list_presets']);
    const pageAudit = byName.get('chrome_page_audit') as any;
    expect(pageAudit.inputSchema.properties.action.enum).toEqual([
      'a11y',
      'report',
      'snapshot',
      'diff',
      'frames',
      'collect',
    ]);
    const cookies = byName.get('chrome_cookies') as any;
    expect(cookies.inputSchema.properties.action.enum).toEqual(['get']);
  });

  test('allowedTools-only tools remain visible in read-only mode', async () => {
    setPolicy({ readOnly: true, allowedTools: ['chrome_javascript', 'chrome_network_capture'] });
    const tools = await collectToolsForList('full', async () => []);
    const names = new Set(tools.map((t) => t.name));
    expect(names.has('chrome_javascript')).toBe(true);
    expect(names.has('chrome_network_capture')).toBe(true);
    const capture = tools.find((tool) => tool.name === 'chrome_network_capture') as any;
    expect(capture.inputSchema.properties.action.enum).toEqual(['export_har']);
  });

  test('disabledTools (exact and wildcard) are pruned', async () => {
    setPolicy({ disabledTools: ['chrome_network_*', 'chrome_cookies'] });
    const names = new Set((await collectToolsForList('full', async () => [])).map((t) => t.name));
    expect(names.has('chrome_network_capture')).toBe(false);
    expect(names.has('chrome_network_request')).toBe(false);
    expect(names.has('chrome_cookies')).toBe(false);
    expect(names.has('chrome_read_page')).toBe(true);
  });

  test('disabledTools wins over read-only safe status', async () => {
    setPolicy({ readOnly: true, disabledTools: ['chrome_background_browser'] });
    const names = new Set((await collectToolsForList('full', async () => [])).map((t) => t.name));
    expect(names.has('chrome_background_browser')).toBe(false);
  });
});

describe('dynamic flow tools', () => {
  test('skipped without a full profile', async () => {
    setPolicy({}, 'full');
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return [];
    };
    await collectToolsForList('minimal', loader);
    await collectToolsForList('core', loader);
    expect(calls).toBe(0);
    await collectToolsForList('full', loader);
    expect(calls).toBe(1);
  });

  test('descriptions, variable labels and tool count are capped', () => {
    const items = Array.from({ length: DYNAMIC_FLOW_LIMITS.maxTools + 5 }, (_, index) => ({
      slug: `flow-${index}`,
      description: 'd'.repeat(400),
      variables: [
        { key: 'target', label: 'L'.repeat(300), type: 'string' },
        { key: 'flag', type: 'boolean', default: true },
      ],
    }));
    const tools = buildDynamicFlowTools(items as any[]);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.length).toBeLessThanOrEqual(DYNAMIC_FLOW_LIMITS.maxTools);
    expect(Buffer.byteLength(JSON.stringify(tools), 'utf8')).toBeLessThanOrEqual(
      DYNAMIC_FLOW_LIMITS.maxTotalBytes,
    );
    expect((tools[0].description as string).length).toBe(DYNAMIC_FLOW_LIMITS.maxDescription);
    const properties = (tools[0].inputSchema as any).properties;
    expect(properties.target.description.length).toBe(DYNAMIC_FLOW_LIMITS.maxVariableLabel);
    expect(properties.includeFailureScreenshot).toMatchObject({
      type: 'boolean',
      default: false,
    });
    expect(properties.timeoutMs).toMatchObject({ type: 'number', minimum: 0 });
  });

  test('dynamic flow schemas are bounded by variables, enum size and total bytes', () => {
    const items = Array.from({ length: 20 }, (_, index) => ({
      slug: `s${index}-` + 'x'.repeat(120),
      description: 'd'.repeat(400),
      variables: Array.from({ length: 40 }, (_, v) => ({
        key: `v${v}-` + 'k'.repeat(100),
        label: 'L'.repeat(300),
        type: 'enum',
        rules: { enum: Array.from({ length: 100 }, (_, e) => 'e'.repeat(200) + e) },
        default: 'd'.repeat(300),
      })),
    }));
    const tools = buildDynamicFlowTools(items as any[]);
    expect(tools.length).toBeGreaterThan(0);
    const bytes = Buffer.byteLength(JSON.stringify(tools), 'utf8');
    expect(bytes).toBeLessThanOrEqual(DYNAMIC_FLOW_LIMITS.maxTotalBytes);
    for (const tool of tools) {
      expect(tool.name.length).toBeLessThanOrEqual(
        'flow.'.length + DYNAMIC_FLOW_LIMITS.maxSlugLength,
      );
      const properties = (tool.inputSchema as any).properties;
      const variableKeys = Object.keys(properties).filter(
        (key) => !(key in RECORD_REPLAY_FLOW_RUN_OPTION_DEFAULTS),
      );
      expect(variableKeys.length).toBeLessThanOrEqual(DYNAMIC_FLOW_LIMITS.maxVariablesPerFlow);
      const first = properties[variableKeys[0]];
      expect(first.enum.length).toBeLessThanOrEqual(DYNAMIC_FLOW_LIMITS.maxEnumItems);
      expect(first.enum[0].length).toBeLessThanOrEqual(DYNAMIC_FLOW_LIMITS.maxEnumValueLength);
      expect(first.description.length).toBeLessThanOrEqual(DYNAMIC_FLOW_LIMITS.maxVariableLabel);
    }
  });

  test('full profile includes dynamic flow tools with instance routing', async () => {
    setPolicy({}, 'full');
    const dynamic = buildDynamicFlowTools([
      { slug: 'demo', description: 'demo flow', variables: [] },
    ] as any[]);
    const tools = await collectToolsForList('full', async () => dynamic);
    const flow = tools.find((tool) => tool.name === 'flow.demo') as any;
    expect(flow).toBeDefined();
    expect(flow.inputSchema.properties.instanceId.description).toMatch(/instanceId/);
  });
});

describe('result compaction and budget', () => {
  test('results without secrets are not re-serialized', () => {
    setPolicy();
    const original = JSON.stringify({ ok: true, nested: { value: 1 } }, null, 2);
    const result = { content: [{ type: 'text', text: original }] } as any;
    const out = sanitizeResult('chrome_network_request', result);
    expect(out).toBe(result);
    expect((out.content[0] as any).text).toBe(original);
  });

  test('pretty results are opt-in for field projection', () => {
    process.env.CHROME_MCP_PRETTY_RESULTS = '1';
    setPolicy();
    const result = {
      content: [{ type: 'text', text: '{"a":{"b":1},"c":2}' }],
    } as any;
    const text = (sanitizeResult('chrome_read_page', result, { select: ['a'] }) as any).content[0]
      .text as string;
    expect(text).toContain('\n  ');
    expect(text).toContain('"a"');
  });

  test('oversized text is replaced with a bounded compact envelope', () => {
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '512';
    setPolicy();
    const result = {
      content: [
        { type: 'text', text: 'x'.repeat(5000) },
        { type: 'image', data: 'A'.repeat(5000), mimeType: 'image/png' },
      ],
    } as any;
    const out = sanitizeResult('get_windows_and_tabs', result) as any;
    const text = out.content[0].text as string;
    const parsed = JSON.parse(text);
    expect(parsed.truncated).toBe(true);
    expect(parsed.totalBytes).toBe(5000);
    expect(typeof parsed.preview).toBe('string');
    expect(parsed.preview.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(512);
    // Image blocks are never truncated.
    expect(out.content[1]).toBe(result.content[1]);

    // Fits again after the cap is disabled.
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '0';
    const unchanged = sanitizeResult('get_windows_and_tabs', result) as any;
    expect(unchanged).toBe(result);
  });

  test('budget applies to sanitized tools too', () => {
    process.env.CHROME_MCP_MAX_RESULT_BYTES = '256';
    setPolicy();
    const result = {
      content: [{ type: 'text', text: `{"body":"${'y'.repeat(2000)}"}` }],
    } as any;
    const text = (sanitizeResult('chrome_console', result) as any).content[0].text as string;
    const parsed = JSON.parse(text);
    expect(parsed.truncated).toBe(true);
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(256);
  });
});
