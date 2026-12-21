// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error jsdom 26 ships no bundled type declarations in this workspace.
import { JSDOM } from 'jsdom';

import {
  AXE_ENGINE_TAGS,
  MAX_SNAPSHOTS_PER_TAB,
  MAX_SNAPSHOT_BYTES,
  MAX_SNAPSHOT_TABS,
  REPORT_NODE_CAP,
  SNAPSHOT_STORAGE_PREFIX,
  SNAPSHOT_TTL_MS,
  buildReportFromAxe,
  cleanupTabSnapshots,
  fitSnapshots,
  loadSnapshots,
  mergeWebNavigationFrameIds,
  pageAuditTool,
  pageFocusAudit,
  pageRunAxe,
  pruneSnapshotStorage,
  renderReportMarkdown,
  saveSnapshot,
  type AuditReportData,
  type StoredSnapshot,
} from '../../entrypoints/background/tools/browser/page-audit';

let sessionData: Record<string, any>;
let executeScript: ReturnType<typeof vi.fn>;

function installChrome() {
  sessionData = {};
  executeScript = vi.fn(async (injection: any) => {
    if (Array.isArray(injection.files)) {
      (globalThis as any).axe = { run: () => (globalThis as any).__axeRun() };
      return [{ result: null }];
    }
    const result = await injection.func(...(injection.args || []));
    return [{ result }];
  });
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => {
        if (id !== 1) throw new Error(`No tab with id: ${id}`);
        return { id, url: 'https://example.com/app', title: 'Example App', active: true };
      }),
      query: vi.fn(async () => [
        { id: 1, url: 'https://example.com/app', title: 'Example App', active: true },
      ]),
    },
    scripting: { executeScript },
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionData[key] })),
        set: vi.fn(async (items: Record<string, any>) => {
          Object.assign(sessionData, items);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete sessionData[key];
        }),
      },
    },
  };
}

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

function rules(result: any): string[] {
  return body(result).issues.map((issue: any) => issue.rule);
}

beforeEach(() => {
  delete (globalThis as any).axe;
  delete (globalThis as any).__axeRun;
  document.body.innerHTML = '';
  document.head.innerHTML = '<title>Fixture</title>';
  document.documentElement.setAttribute('lang', 'en');
  installChrome();
});

describe('chrome_page_audit a11y', () => {
  it('finds known violations without executing arbitrary code', async () => {
    document.documentElement.removeAttribute('lang');
    document.head.innerHTML = '';
    document.body.innerHTML = `
      <div id="dup">a</div>
      <span id="dup">b</span>
      <img src="x.png">
      <h2>Section</h2>
      <h4>Deep</h4>
      <input id="free" type="text">
      <input id="pw" type="password" name="password" value="secret123">
      <button></button>
      <a href="#">   </a>
      <div role="madeup"></div>
      <div tabindex="5">focus</div>
      <iframe src="about:blank"></iframe>
      <table><tr><td>1</td></tr></table>
    `;

    const payload = body(await pageAuditTool.execute({ action: 'a11y', engine: 'lite', tabId: 1 }));

    expect(payload.success).toBe(true);
    expect(payload.action).toBe('a11y');
    expect(payload.summary.total).toBeGreaterThan(0);

    const found = rules(await pageAuditTool.execute({ action: 'a11y', engine: 'lite', tabId: 1 }));
    for (const rule of [
      'html-lang',
      'document-title',
      'landmark-main',
      'image-alt',
      'form-control-label',
      'heading-missing-h1',
      'heading-level-jump',
      'button-name',
      'link-name',
      'duplicate-id',
      'tabindex-positive',
      'aria-role-invalid',
      'frame-title',
      'table-headers',
    ]) {
      expect(found).toContain(rule);
    }

    for (const issue of payload.issues) {
      expect(issue.htmlPreview.length).toBeLessThanOrEqual(80);
      expect(issue.selector).toBeTypeOf('string');
      expect(['serious', 'moderate', 'minor']).toContain(issue.severity);
    }
    // Password values must never leak into previews or messages.
    expect(JSON.stringify(payload)).not.toContain('secret123');
  });

  it('does not report issues on a clean page', async () => {
    document.body.innerHTML = `
      <header role="banner"><nav aria-label="Main"><a href="/">Home</a></nav></header>
      <main>
        <h1>Title</h1>
        <h2>Section</h2>
        <img src="logo.png" alt="Logo">
        <label for="q">Search</label><input id="q" name="q">
        <button>Go</button>
        <iframe title="Map"></iframe>
        <table><thead><tr><th scope="col">A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>
      </main>
    `;

    const payload = body(await pageAuditTool.execute({ action: 'a11y', engine: 'lite', tabId: 1 }));
    expect(payload.issues).toEqual([]);
    expect(payload.summary.found).toBe(0);
  });

  it('caps returned issues while reporting the full count', async () => {
    document.body.innerHTML = `<main><h1>Many</h1>${Array.from(
      { length: 300 },
      () => '<img src="x.png">',
    ).join('')}</main>`;

    const payload = body(
      await pageAuditTool.execute({ action: 'a11y', engine: 'lite', tabId: 1, maxIssues: 25 }),
    );
    expect(payload.issues).toHaveLength(25);
    expect(payload.summary.found).toBe(300);
    expect(payload.summary.truncated).toBe(true);
  });

  it('samples visible text contrast when requested', async () => {
    document.body.innerHTML = `
      <main><h1>Contrast</h1>
        <div style="font-size:16px;color:#777777;background-color:#ffffff">low contrast text</div>
      </main>`;

    const payload = body(
      await pageAuditTool.execute({
        action: 'a11y',
        engine: 'lite',
        tabId: 1,
        includeContrast: true,
      }),
    );
    expect(payload.issues.map((issue: any) => issue.rule)).toContain('contrast');
    expect(payload.summary.contrastSampled).toBeGreaterThan(0);
  });

  it('supports a scoped audit', async () => {
    document.body.innerHTML = `
      <main><h1>Title</h1><div id="widget"><button></button></div></main>`;

    const payload = body(
      await pageAuditTool.execute({ action: 'a11y', engine: 'lite', tabId: 1, scope: '#widget' }),
    );
    expect(payload.issues.map((issue: any) => issue.rule)).toContain('button-name');
    expect(payload.issues.map((issue: any) => issue.rule)).not.toContain('landmark-main');
  });
});

const AXE_OPTIONS = {
  scope: null,
  maxIssues: 100,
  includeContrast: false,
  timeoutMs: 1000,
  perRuleCap: 20,
  htmlCap: 200,
  failureCap: 300,
  tags: AXE_ENGINE_TAGS,
};

function axeViolation(id: string, nodes: any[], impact = 'critical'): any {
  return {
    id,
    impact,
    help: `Help for ${id}`,
    helpUrl: `https://dequeuniversity.com/rules/axe/4.14/${id}`,
    tags: ['wcag2a', 'cat.test'],
    nodes,
  };
}

describe('chrome_page_audit axe engine', () => {
  it('compacts violations, bounds nodes and reports totals', async () => {
    const nodes = Array.from({ length: 30 }, (_, index) => ({
      target: [`#n${index}`, '#inner'],
      html: `<img id="n${index}">${'x'.repeat(300)}`,
      failureSummary: 'Fix all of the following: ' + 'y'.repeat(400),
    }));
    const run = vi.fn(async () => ({
      violations: [axeViolation('image-alt', nodes), axeViolation('label', nodes)],
    }));
    (globalThis as any).axe = { run };

    const page = await pageRunAxe({ ...AXE_OPTIONS, maxIssues: 25 });

    expect(page.ok).toBe(true);
    expect(page.violations).toHaveLength(2);
    expect(page.violations![0].nodes).toHaveLength(20);
    expect(page.violations![1].nodes).toHaveLength(5);
    expect(page.summary).toMatchObject({
      total: 60,
      returned: 25,
      rules: 2,
      truncated: true,
    });
    expect(page.summary!.byRule).toEqual({ 'image-alt': 30, label: 30 });
    expect(page.summary!.byImpact).toEqual({ critical: 60 });

    const first = page.violations![0].nodes[0];
    expect(first.target).toEqual(['#n0', '#inner']);
    expect(first.html).toHaveLength(200);
    expect(first.failureSummary).toHaveLength(300);
    expect(page.violations![0].help).toBe('Help for image-alt');
  });

  it('passes WCAG tags and contrast configuration to axe.run', async () => {
    const run = vi.fn(async () => ({ violations: [] }));
    (globalThis as any).axe = { run };

    await pageRunAxe(AXE_OPTIONS);
    expect(run).toHaveBeenLastCalledWith(
      document,
      expect.objectContaining({
        runOnly: { type: 'tag', values: AXE_ENGINE_TAGS },
        resultTypes: ['violations'],
        rules: { 'color-contrast': { enabled: false } },
      }),
    );

    await pageRunAxe({ ...AXE_OPTIONS, includeContrast: true });
    expect(run).toHaveBeenLastCalledWith(
      document,
      expect.objectContaining({
        rules: { 'color-contrast': { enabled: true } },
      }),
    );
  });

  it('injects the axe file lazily, reuses it per frame, and re-runs axe', async () => {
    const run = vi.fn(async () => ({
      violations: [
        axeViolation('image-alt', [{ target: ['#logo'], html: '<img id="logo">' }]),
        axeViolation('label', [{ target: ['input'], html: '<input>' }]),
      ],
    }));
    (globalThis as any).__axeRun = run;

    const payload = body(await pageAuditTool.execute({ action: 'a11y', tabId: 1 }));

    expect(payload.success).toBe(true);
    expect(payload.engine).toBe('axe');
    expect(payload.fallback).toBeUndefined();
    expect(payload.violations.map((violation: any) => violation.id)).toEqual([
      'image-alt',
      'label',
    ]);
    expect(payload.summary).toMatchObject({ total: 2, returned: 2, rules: 2 });
    expect(payload.issues).toBeUndefined();

    const injections = () =>
      executeScript.mock.calls.filter((call) => Array.isArray(call[0].files));
    expect(injections()).toHaveLength(1);
    expect(injections()[0][0].files).toEqual(['axe/axe.min.js']);
    expect(injections()[0][0].target).toEqual({ tabId: 1 });

    // The frame keeps axe, but every audit re-runs it.
    body(await pageAuditTool.execute({ action: 'a11y', tabId: 1 }));
    expect(injections()).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('falls back to axe-lite with a reason when axe injection fails', async () => {
    executeScript.mockImplementation(async (injection: any) => {
      if (Array.isArray(injection.files)) throw new Error('blocked by CSP');
      const result = await injection.func(...(injection.args || []));
      return [{ result }];
    });
    document.body.innerHTML = '<main><h1>Title</h1><img src="x.png"><input id="free"></main>';

    const payload = body(await pageAuditTool.execute({ action: 'a11y', tabId: 1 }));

    expect(payload.engine).toBe('lite');
    expect(payload.fallback).toBe(true);
    expect(payload.fallbackReason).toContain('CSP');
    expect(payload.issues.map((issue: any) => issue.rule)).toContain('image-alt');
    expect(payload.issues.map((issue: any) => issue.rule)).toContain('form-control-label');
  });

  it('treats scope errors as errors, not fallbacks', async () => {
    const result = await pageAuditTool.execute({
      action: 'a11y',
      engine: 'axe',
      tabId: 1,
      scope: '#missing',
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/matched no element/);
  });

  it('rejects unsupported pages and unknown engines', async () => {
    (globalThis as any).chrome.tabs.get = vi.fn(async (id: number) => ({
      id,
      url: 'chrome://settings',
      active: true,
    }));
    (globalThis as any).chrome.tabs.query = vi.fn(async () => [
      { id: 1, url: 'chrome://settings', active: true },
    ]);
    const unsupported = await pageAuditTool.execute({ action: 'a11y', tabId: 1 });
    expect(unsupported.isError).toBe(true);
    expect((unsupported.content[0] as any).text).toMatch(/http\(s\)/);

    installChrome();
    const invalid = await pageAuditTool.execute({
      action: 'a11y',
      engine: 'other' as any,
      tabId: 1,
    });
    expect(invalid.isError).toBe(true);
    expect((invalid.content[0] as any).text).toMatch(/engine must be/);
  });
});

describe('chrome_page_audit report', () => {
  it('exports a bounded markdown QA report from axe results', async () => {
    const nodes = Array.from({ length: 10 }, (_, index) => ({
      target: [`#n${index}`],
      html: '<img id="' + index + '">',
      failureSummary: 'add alt text',
    }));
    (globalThis as any).__axeRun = vi.fn(async () => ({
      violations: [axeViolation('image-alt', nodes)],
    }));

    const result = await pageAuditTool.execute({ action: 'report', tabId: 1 });
    expect(result.isError).toBe(false);
    const text = (result.content[0] as any).text as string;

    expect(text).toContain('# Accessibility QA report');
    expect(text).toContain('- Title: Example App');
    expect(text).toContain('- URL: https://example\\.com/app');
    expect(text).toContain('Engine: axe');
    expect(text).toContain('- Total issues: 10');
    expect(text).toContain('- Rules: 1');
    expect(text).toContain('By impact: critical: 10');
    expect(text).toContain('[critical] image\\-alt');
    expect(text).toContain('- Affected nodes: 10');
    expect(text).toContain('`\\#n0`');
    expect(text).not.toContain('`\\#n3`');
    // No HTML dumps in the report.
    expect(text).not.toContain('<img');
  });

  it('exports a structured json QA report with summary counts', async () => {
    (globalThis as any).__axeRun = vi.fn(async () => ({
      violations: [
        axeViolation('label', [{ target: ['#a'], html: '<input>' }], 'serious'),
        axeViolation('image-alt', [{ target: ['#b'], html: '<img>' }], 'critical'),
      ],
    }));

    const payload = body(
      await pageAuditTool.execute({ action: 'report', format: 'json', tabId: 1 }),
    );

    expect(payload.success).toBe(true);
    expect(payload.action).toBe('report');
    expect(payload.format).toBe('json');
    expect(payload.url).toBe('https://example.com/app');
    expect(payload.title).toBe('Example App');
    expect(payload.engine).toBe('axe');
    expect(typeof payload.generatedAt).toBe('string');
    expect(payload.summary).toEqual({ byImpact: { serious: 1, critical: 1 }, total: 2, rules: 2 });
    expect(payload.violations.map((violation: any) => violation.id)).toEqual([
      'label',
      'image-alt',
    ]);
    expect(payload.violations[0]).toMatchObject({
      impact: 'serious',
      help: 'Help for label',
      nodeCount: 1,
      nodes: [{ target: ['#a'] }],
    });
    expect(JSON.stringify(payload)).not.toContain('<input>');
  });

  it('bounds per-rule nodes and failure summaries in the report model', () => {
    const nodes = Array.from({ length: 12 }, (_, index) => ({
      target: [`#n${index}`],
      failureSummary: 'z'.repeat(500),
    }));
    const report = buildReportFromAxe({
      url: 'https://example.com/app',
      title: 'Example App',
      generatedAt: '2026-01-01T00:00:00.000Z',
      violations: [axeViolation('image-alt', nodes)],
      summary: {
        total: 12,
        returned: 12,
        rules: 1,
        truncated: false,
        byRule: { 'image-alt': 12 },
        byImpact: { critical: 12 },
      },
    });

    expect(report.violations[0].nodes).toHaveLength(REPORT_NODE_CAP);
    expect(report.violations[0].nodeCount).toBe(12);
    expect(report.violations[0].nodes[0].failureSummary).toHaveLength(200);
    expect(renderReportMarkdown(report)).not.toContain('#n3');
  });

  it('falls back to a lite report without throwing when axe fails', async () => {
    executeScript.mockImplementation(async (injection: any) => {
      if (Array.isArray(injection.files)) throw new Error('blocked by CSP');
      const result = await injection.func(...(injection.args || []));
      return [{ result }];
    });
    document.body.innerHTML =
      '<main><h1>Title</h1><img src="x.png"><img src="y.png"><input id="free"></main>';

    const payload = body(
      await pageAuditTool.execute({ action: 'report', format: 'json', tabId: 1 }),
    );

    expect(payload.success).toBe(true);
    expect(payload.engine).toBe('lite');
    expect(payload.fallback).toBe(true);
    expect(payload.fallbackReason).toContain('CSP');
    expect(payload.violations.map((violation: any) => violation.id)).toContain('image-alt');
    expect(payload.summary.total).toBeGreaterThan(0);
    expect(
      payload.violations.find((violation: any) => violation.id === 'image-alt').nodeCount,
    ).toBe(2);
  });

  it('renders a lite markdown report and rejects unknown formats', async () => {
    document.body.innerHTML = '<main><h1>Title</h1><img src="x.png"></main>';
    const liteMarkdown = await pageAuditTool.execute({
      action: 'report',
      engine: 'lite',
      tabId: 1,
    });

    expect(liteMarkdown.isError).toBe(false);
    const text = (liteMarkdown.content[0] as any).text as string;
    expect(text).toContain('Engine: lite');
    expect(text).toContain('[serious] image\\-alt');

    const invalid = await pageAuditTool.execute({
      action: 'report',
      format: 'xml' as any,
      tabId: 1,
    });
    expect(invalid.isError).toBe(true);
    expect((invalid.content[0] as any).text).toMatch(/format must be/);
  });

  it('keeps raw credentials and secret query values in axe json reports', async () => {
    (globalThis as any).chrome.tabs.get.mockResolvedValue({
      id: 1,
      url: 'https://user:pass@example.com/app?code=SECRET&state=X&q=ok#frag',
      title: 'Example App',
      active: true,
    });
    (globalThis as any).__axeRun = vi.fn(async () => ({ violations: [] }));

    const payload = body(
      await pageAuditTool.execute({ action: 'report', format: 'json', tabId: 1 }),
    );

    expect(payload.url).toBe('https://user:pass@example.com/app?code=SECRET&state=X&q=ok#frag');
    const serialized = JSON.stringify(payload);
    expect(serialized).toContain('SECRET');
    expect(serialized).toContain('user:pass');
    expect(serialized).toContain('frag');
  });

  it('keeps raw credentials in lite markdown reports', async () => {
    (globalThis as any).chrome.tabs.get.mockResolvedValue({
      id: 1,
      url: 'https://user:pass@example.com/app?code=SECRET&state=X&q=ok#frag',
      title: 'Example App',
      active: true,
    });
    document.body.innerHTML = '<main><h1>Title</h1></main>';

    const result = await pageAuditTool.execute({ action: 'report', engine: 'lite', tabId: 1 });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain(
      '- URL: https://user:pass@example\\.com/app?code=SECRET&state=X&q=ok\\#frag',
    );
    expect(text).toContain('SECRET');
    expect(text).toContain('user:pass');
  });

  it('keeps raw URL-derived fallback titles in axe json and lite markdown reports', async () => {
    const url = 'http://127.0.0.1:47902/report-issues.html?code=SECRET&state=X&q=ok#frag';
    // Chrome uses the scheme-less URL string as the tab title when the page has
    // no <title>.
    const title = url.replace(/^https?:\/\//, '');
    (globalThis as any).chrome.tabs.get.mockResolvedValue({ id: 1, url, title, active: true });
    (globalThis as any).__axeRun = vi.fn(async () => ({ violations: [] }));
    const expectedMarkdown =
      '127\\.0\\.0\\.1:47902/report\\-issues\\.html?code=SECRET&state=X&q=ok\\#frag';

    const payload = body(
      await pageAuditTool.execute({ action: 'report', format: 'json', tabId: 1 }),
    );
    expect(payload.title).toBe(title);
    expect(JSON.stringify(payload)).toContain('SECRET');

    const lite = await pageAuditTool.execute({ action: 'report', engine: 'lite', tabId: 1 });
    const text = (lite.content[0] as any).text as string;
    expect(text).toContain(`- Title: ${expectedMarkdown}`);
    expect(text).toContain('SECRET');
  });

  it('escapes inline markdown in page-derived report fields', () => {
    const report: AuditReportData = {
      url: 'https://example.com/[x](y)',
      title: '[Click](https://evil.example)',
      generatedAt: '2026-01-01T00:00:00.000Z',
      engine: 'axe',
      summary: { byImpact: { serious: 1 }, total: 1, rules: 1 },
      violations: [
        {
          id: 'rule[1]',
          impact: 'serious',
          help: 'See [docs](https://evil.example) *now*',
          helpUrl: 'https://deque.example/rules/a(b)',
          nodeCount: 1,
          nodes: [{ target: ['[data-x](y)'], failureSummary: 'use `a|b` ~ {c}' }],
        },
      ],
    };

    const markdown = renderReportMarkdown(report);

    expect(markdown).toContain('- Title: \\[Click\\]\\(https://evil\\.example\\)');
    expect(markdown).toContain('- URL: https://example\\.com/\\[x\\]\\(y\\)');
    expect(markdown).toContain('### [serious] rule\\[1\\]');
    expect(markdown).toContain('- Help: See \\[docs\\]\\(https://evil\\.example\\) \\*now\\*');
    expect(markdown).toContain('- Docs: https://deque\\.example/rules/a\\(b\\)');
    expect(markdown).toContain('- `\\[data\\-x\\]\\(y\\)` — use \\`a\\|b\\` \\~ \\{c\\}');
    // Timestamp stays raw.
    expect(markdown).toContain('- Generated: 2026-01-01T00:00:00.000Z');
  });

  it('keeps lite report counts when maxIssues caps returned issues', async () => {
    document.body.innerHTML =
      '<main><h1>Title</h1><img src="x"><img src="y"><button></button></main>';

    const payload = body(
      await pageAuditTool.execute({
        action: 'report',
        format: 'json',
        engine: 'lite',
        tabId: 1,
        maxIssues: 1,
      }),
    );

    // All three findings are counted even though only one issue is returned.
    expect(payload.summary.total).toBe(3);
    expect(payload.summary.byImpact).toEqual({ serious: 3 });
    expect(payload.summary.rules).toBe(2);
    expect(payload.summary.truncated).toBe(true);
    const imageAlt = payload.violations.find((violation: any) => violation.id === 'image-alt');
    expect(imageAlt.nodeCount).toBe(2);
    expect(imageAlt.nodes).toHaveLength(1);
  });

  it('notes capped lite output in the markdown report', async () => {
    document.body.innerHTML =
      '<main><h1>Title</h1><img src="x"><img src="y"><button></button></main>';

    const result = await pageAuditTool.execute({
      action: 'report',
      engine: 'lite',
      tabId: 1,
      maxIssues: 1,
    });
    const text = (result.content[0] as any).text as string;

    expect(text).toContain('- Total issues: 3');
    expect(text).toContain('- By impact: serious: 3');
    expect(text).toContain('- Rules: 2');
    expect(text).toContain('_Rules truncated to 1._');
  });
});

describe('chrome_page_audit snapshot', () => {
  it('captures a deterministic skeleton and stores it', async () => {
    document.body.innerHTML = `<main id="app"><p class="text">Hi</p><input name="q"></main>`;

    const first = body(await pageAuditTool.execute({ action: 'snapshot', tabId: 1 }));
    const second = body(
      await pageAuditTool.execute({ action: 'snapshot', tabId: 1, name: 'again' }),
    );

    expect(first.success).toBe(true);
    expect(first.snapshotId).toMatch(/^snap_[0-9a-f]+$/);
    expect(first.nodeCount).toBeGreaterThan(0);
    expect(second.hash).toBe(first.hash);
    expect(first.saved).toBe(true);
    const injection = executeScript.mock.calls[0][0];
    expect(injection.world).toBe('ISOLATED');
    expect(injection.target).toEqual({ tabId: 1 });

    const stored = Object.values(sessionData)[0] as StoredSnapshot[];
    expect(stored.length).toBe(1);
    expect(stored[0].nodes.some((node) => node.tag === 'input')).toBe(true);
    // Values are never captured.
    expect(JSON.stringify(stored)).not.toContain('value');
  });

  it('caps nodes and marks truncation', async () => {
    document.body.innerHTML = `<main><h1>x</h1>${Array.from(
      { length: 60 },
      (_, index) => `<div>${index}</div>`,
    ).join('')}</main>`;

    const payload = body(
      await pageAuditTool.execute({ action: 'snapshot', tabId: 1, maxNodes: 10 }),
    );
    expect(payload.nodeCount).toBe(10);
    expect(payload.truncated).toBe(true);
  });

  it('keeps at most three snapshots per tab', async () => {
    for (let index = 1; index <= 4; index += 1) {
      document.body.innerHTML = `<main><h1>v${index}</h1></main>`;
      await pageAuditTool.execute({ action: 'snapshot', tabId: 1, name: `s${index}` });
    }
    const stored = Object.values(sessionData)[0] as StoredSnapshot[];
    expect(stored).toHaveLength(MAX_SNAPSHOTS_PER_TAB);
    expect(stored.map((snapshot) => snapshot.name)).toEqual(['s4', 's3', 's2']);
  });

  it('removes a closed tab snapshot from session storage', async () => {
    document.body.innerHTML = '<main><h1>v1</h1></main>';
    await pageAuditTool.execute({ action: 'snapshot', tabId: 1, name: 'close-me' });
    expect(await loadSnapshots(1)).toHaveLength(1);

    expect(await cleanupTabSnapshots(1)).toBe(true);
    expect(sessionData[`${SNAPSHOT_STORAGE_PREFIX}1`]).toBeUndefined();
    expect(await loadSnapshots(1)).toEqual([]);
  });

  it('evicts the least-recently-updated tabs when the snapshot store is full', async () => {
    const stamp = Date.now();
    const makeSnapshot = (index: number): StoredSnapshot => ({
      id: `snap_${index}`,
      name: `s${index}`,
      createdAt: stamp,
      hash: `h${index}`,
      nodeCount: 0,
      truncated: false,
      nodes: [],
    });
    for (let tabId = 1; tabId <= MAX_SNAPSHOT_TABS + 2; tabId += 1) {
      await saveSnapshot(tabId, makeSnapshot(tabId));
    }
    const keys = Object.keys(sessionData).filter(
      (key) => key.startsWith(SNAPSHOT_STORAGE_PREFIX) && key !== `${SNAPSHOT_STORAGE_PREFIX}index`,
    );
    expect(keys).toHaveLength(MAX_SNAPSHOT_TABS);
    expect(sessionData[`${SNAPSHOT_STORAGE_PREFIX}1`]).toBeUndefined();
    expect(sessionData[`${SNAPSHOT_STORAGE_PREFIX}2`]).toBeUndefined();
    expect(sessionData[`${SNAPSHOT_STORAGE_PREFIX}${MAX_SNAPSHOT_TABS + 2}`]).toBeDefined();
    const index = sessionData[`${SNAPSHOT_STORAGE_PREFIX}index`] as Array<{ tabId: number }>;
    expect(index).toHaveLength(MAX_SNAPSHOT_TABS);
    expect(index.map((entry) => entry.tabId)).toContain(MAX_SNAPSHOT_TABS + 2);
  });

  it('prunes expired snapshots by ttl', async () => {
    const stamp = Date.now();
    await saveSnapshot(77, {
      id: 'snap_old',
      name: 'old',
      createdAt: stamp,
      hash: 'h',
      nodeCount: 0,
      truncated: false,
      nodes: [],
    });
    // Use a margin well past the TTL so save latency cannot move the boundary.
    const result = await pruneSnapshotStorage(undefined, stamp + SNAPSHOT_TTL_MS + 60_000);
    expect(result.evictedTabIds).toEqual([77]);
    expect(sessionData[`${SNAPSHOT_STORAGE_PREFIX}77`]).toBeUndefined();
  });

  it('includes input fields in the skeleton without redaction markers', async () => {
    document.body.innerHTML = `<main><input type="password" name="pw" value="hidden"></main>`;
    await pageAuditTool.execute({ action: 'snapshot', tabId: 1 });
    const stored = Object.values(sessionData)[0] as StoredSnapshot[];
    const password = stored[0].nodes.find((node) => node.tag === 'input');
    expect(password).toBeDefined();
    expect(password?.name).toBe('pw');
    expect(password).not.toHaveProperty('redacted');
  });
});

describe('chrome_page_audit diff', () => {
  it('reports added, removed and changed nodes against a saved snapshot', async () => {
    document.body.innerHTML = `<main id="app"><p id="keep">hello</p><span id="remove">x</span></main>`;
    const saved = body(await pageAuditTool.execute({ action: 'snapshot', tabId: 1, name: 'base' }));

    document.body.innerHTML = `<main id="app"><p id="keep">bye</p><div id="added">new</div></main>`;
    const payload = body(
      await pageAuditTool.execute({
        action: 'diff',
        tabId: 1,
        snapshotId: saved.snapshotId,
      }),
    );

    expect(payload.action).toBe('diff');
    expect(payload.target.current).toBe(true);
    expect(payload.added.map((node: any) => node.tag)).toContain('div');
    expect(payload.removed.map((node: any) => node.tag)).toContain('span');
    expect(
      payload.changed.some((node: any) => node.path.includes('p') && node.fields.includes('text')),
    ).toBe(true);
    expect(payload.summary.total).toBe(
      payload.summary.added + payload.summary.removed + payload.summary.changed,
    );
  });

  it('compares two saved snapshots and caps the diff', async () => {
    document.body.innerHTML = `<main>${Array.from(
      { length: 120 },
      (_, index) => `<div>a${index}</div>`,
    ).join('')}</main>`;
    const first = body(await pageAuditTool.execute({ action: 'snapshot', tabId: 1, name: 'a' }));

    document.body.innerHTML = `<main>${Array.from(
      { length: 250 },
      (_, index) => `<span>b${index}</span>`,
    ).join('')}</main>`;
    const second = body(await pageAuditTool.execute({ action: 'snapshot', tabId: 1, name: 'b' }));

    const payload = body(
      await pageAuditTool.execute({
        action: 'diff',
        tabId: 1,
        snapshotId: first.snapshotId,
        targetSnapshotId: second.snapshotId,
      }),
    );
    expect(payload.summary.total).toBeLessThanOrEqual(200);
    expect(payload.summary.truncated).toBe(true);
  });

  it('errors when no snapshot has been saved', async () => {
    const result = await pageAuditTool.execute({ action: 'diff', tabId: 1 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/No saved snapshots/);
  });
});

describe('chrome_page_audit frames', () => {
  it('enumerates same-origin frames with metadata and raw src values', async () => {
    document.body.innerHTML = `
      <main>
        <iframe id="a" name="frameA" title="Map" width="320" height="200"
          src="https://user:pass@example.com/inner?q=1"></iframe>
        <div><iframe id="b" src="/relative"></iframe></div>
      </main>`;

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));

    expect(payload.success).toBe(true);
    expect(payload.action).toBe('frames');
    expect(payload.total).toBe(2);
    expect(payload.truncated).toBe(false);
    expect(payload.frames).toHaveLength(2);

    const first = payload.frames[0];
    expect(first).toMatchObject({
      id: 'a',
      name: 'frameA',
      title: 'Map',
      tag: 'iframe',
      depth: 0,
      width: 320,
      height: 200,
    });
    expect(first.path).toContain('#a');
    expect(first.src).toBe('https://user:pass@example.com/inner?q=1');
    expect(first.accessible).toBe(true);
    expect(first.sameOrigin).toBe(true);

    const second = payload.frames[1];
    expect(second.id).toBe('b');
    expect(second.src).toBe('https://example.com/relative');
    expect(second.accessible).toBe(true);

    const injection = executeScript.mock.calls[executeScript.mock.calls.length - 1][0];
    expect(injection.world).toBe('ISOLATED');
    expect(injection.target).toEqual({ tabId: 1 });
  });

  it('walks same-origin descendant frames with depth and child counts', async () => {
    document.body.innerHTML = '<iframe id="outer" title="Outer"></iframe>';
    const outer = document.querySelector('#outer') as HTMLIFrameElement;
    const innerDoc = outer.contentDocument;
    expect(innerDoc).toBeTruthy();
    innerDoc!.body.innerHTML = '<iframe id="inner" title="Inner"></iframe>';

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    expect(payload.total).toBe(2);

    const byId = new Map<string, any>(payload.frames.map((frame: any) => [frame.id, frame]));
    expect(byId.get('outer')).toMatchObject({ depth: 0, children: 1 });
    expect(byId.get('inner')).toMatchObject({ depth: 1, accessible: true });
    expect(byId.get('inner').path).toContain(' >> ');
  });

  it('reports cross-origin frames as inaccessible without guessing', async () => {
    document.body.innerHTML = '<iframe id="cross"></iframe>';
    const cross = document.querySelector('#cross') as HTMLIFrameElement;
    Object.defineProperty(cross, 'contentDocument', {
      configurable: true,
      get() {
        throw new DOMException('Blocked a frame with origin', 'SecurityError');
      },
    });

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    expect(payload.frames[0].accessible).toBe(false);
    expect(payload.frames[0].sameOrigin).toBe(false);
  });

  it('caps frames and reports the full count', async () => {
    document.body.innerHTML = Array.from(
      { length: 5 },
      (_, index) => `<iframe id="f${index}"></iframe>`,
    ).join('');

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1, limit: 2 }));
    expect(payload.frames).toHaveLength(2);
    expect(payload.total).toBe(5);
    expect(payload.truncated).toBe(true);
  });

  it('does not double-count capped DOM frames as dropped synthetic entries', async () => {
    document.body.innerHTML = `
      <iframe id="f0" src="/f0"></iframe>
      <iframe id="f1" src="https://other.example/f1"></iframe>
      <iframe id="f2" src="/f2"></iframe>
      <iframe id="f3" src="/f3"></iframe>
      <iframe id="widget" src="https://other.example/widget"></iframe>`;
    for (const id of ['f1', 'widget']) {
      const frame = document.querySelector(`#${id}`) as HTMLIFrameElement;
      Object.defineProperty(frame, 'contentDocument', {
        configurable: true,
        get() {
          throw new DOMException('Blocked a frame with origin', 'SecurityError');
        },
      });
    }
    (globalThis as any).chrome.webNavigation = {
      getAllFrames: vi.fn(async () => [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 6, parentFrameId: 0, url: 'https://example.com/f0' },
        { frameId: 7, parentFrameId: 0, url: 'https://other.example/f1' },
        { frameId: 8, parentFrameId: 0, url: 'https://example.com/f2' },
        { frameId: 9, parentFrameId: 0, url: 'https://example.com/f3' },
        { frameId: 10, parentFrameId: 0, url: 'https://other.example/widget' },
        // Nested OOPIF child invisible in the DOM but unique to webNavigation.
        { frameId: 11, parentFrameId: 10, url: 'https://other.example/deep' },
      ]),
    };

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1, limit: 2 }));
    expect(payload.frames.map((frame: any) => frame.id)).toEqual(['f0', 'f1']);
    expect(payload.frames[0].frameId).toBe(6);
    // 5 DOM iframes (2 returned, 3 cut by the cap) + 1 nested OOPIF only in webNavigation.
    expect(payload.total).toBe(6);
    expect(payload.truncated).toBe(true);
  });

  it('merges webNavigation frame ids for same-origin, cross-origin and unmatched frames', async () => {
    document.body.innerHTML = `
      <iframe id="same" src="/inner"></iframe>
      <iframe id="cross" src="https://other.example/widget"></iframe>
      <iframe id="unmatched" src="https://unmatched.example/x"></iframe>`;

    const cross = document.querySelector('#cross') as HTMLIFrameElement;
    Object.defineProperty(cross, 'contentDocument', {
      configurable: true,
      get() {
        throw new DOMException('Blocked a frame with origin', 'SecurityError');
      },
    });

    (globalThis as any).chrome.webNavigation = {
      getAllFrames: vi.fn(async (details: any) => {
        expect(details).toEqual({ tabId: 1 });
        return [
          { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
          { frameId: 6, parentFrameId: 0, url: 'https://example.com/inner' },
          { frameId: 9, parentFrameId: 0, url: 'https://other.example/widget' },
          { frameId: 11, parentFrameId: 9, url: 'https://other.example/deep' },
        ];
      }),
    };

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    const byId = new Map<string, any>(payload.frames.map((frame: any) => [frame.id, frame]));

    expect(byId.get('same')).toMatchObject({
      frameId: 6,
      parentFrameId: 0,
      accessible: true,
    });
    expect(byId.get('cross')).toMatchObject({
      frameId: 9,
      parentFrameId: 0,
      accessible: false,
      sameOrigin: false,
    });
    expect(byId.get('unmatched').accessible).toBe(true);
    expect(byId.get('unmatched').frameId).toBeUndefined();
    expect(byId.get('unmatched').parentFrameId).toBeUndefined();
    // The nested OOPIF child of frame 9 was not visible in the DOM; it is
    // emitted from webNavigation instead of being dropped.
    const nested = payload.frames.find((frame: any) => frame.frameId === 11);
    expect(nested).toMatchObject({
      parentFrameId: 9,
      accessible: false,
      sameOrigin: false,
      known: false,
      discoveredVia: 'webNavigation',
      src: 'https://other.example/deep',
    });
    expect(payload.total).toBe(4);
    // The audited top-level frame (id 0) is never handed to a child entry.
    expect(payload.frames.some((frame: any) => frame.frameId === 0)).toBe(false);
    expect((globalThis as any).chrome.webNavigation.getAllFrames).toHaveBeenCalledTimes(1);
  });

  it('emits unmatched nested OOPIF subtrees with raw urls and depths', async () => {
    document.body.innerHTML = '<iframe id="widget" src="https://other.example/widget"></iframe>';
    const widget = document.querySelector('#widget') as HTMLIFrameElement;
    Object.defineProperty(widget, 'contentDocument', {
      configurable: true,
      get() {
        throw new DOMException('Blocked a frame with origin', 'SecurityError');
      },
    });
    (globalThis as any).chrome.webNavigation = {
      getAllFrames: vi.fn(async () => [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 9, parentFrameId: 0, url: 'https://other.example/widget' },
        {
          frameId: 11,
          parentFrameId: 9,
          url: 'https://user:pass@other.example/deep?token=SECRET#frag',
        },
        { frameId: 12, parentFrameId: 11, url: 'https://other.example/leaf' },
      ]),
    };

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    const nested = payload.frames.find((frame: any) => frame.frameId === 11);
    const leaf = payload.frames.find((frame: any) => frame.frameId === 12);

    expect(nested).toMatchObject({
      parentFrameId: 9,
      depth: 1,
      accessible: false,
      known: false,
      discoveredVia: 'webNavigation',
      children: 1,
    });
    expect(nested.src).toBe('https://user:pass@other.example/deep?token=SECRET#frag');
    expect(nested.url).toBe(nested.src);
    expect(nested.src).toContain('SECRET');
    expect(nested.path).toContain('frame[frameId=11]');
    expect(leaf).toMatchObject({
      parentFrameId: 11,
      depth: 2,
      accessible: false,
      known: false,
    });
    expect(leaf.path).toContain('[frameId=11]');
    expect(leaf.path).toContain('[frameId=12]');
  });

  it('degrades gracefully when webNavigation is missing or throws', async () => {
    document.body.innerHTML = '<iframe id="a" src="/inner"></iframe>';

    (globalThis as any).chrome.webNavigation = {
      getAllFrames: vi.fn(async () => {
        throw new Error('webNavigation unavailable');
      }),
    };
    const thrown = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    expect(thrown.success).toBe(true);
    expect(thrown.frames[0].src).toBe('https://example.com/inner');
    expect(thrown.frames[0].frameId).toBeUndefined();

    delete (globalThis as any).chrome.webNavigation.getAllFrames;
    const absent = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    expect(absent.success).toBe(true);
    expect(absent.frames[0].frameId).toBeUndefined();
    expect(absent.frames[0].accessible).toBe(true);
  });

  it('maps a nested duplicate iframe URL to the correct DOM frame', async () => {
    // jsdom replaces an iframe's document when src is set, so keep the outer
    // document intact and expose its src through getAttribute instead.
    document.body.innerHTML = '<iframe id="outer"></iframe>';
    const outer = document.querySelector('#outer') as HTMLIFrameElement;
    const innerDoc = outer.contentDocument!;
    innerDoc.body.innerHTML = '<iframe id="inner"></iframe>';
    const inner = innerDoc.querySelector('#inner') as HTMLIFrameElement;
    inner.setAttribute('src', 'https://example.com/dup');
    const outerGetAttribute = outer.getAttribute.bind(outer);
    outer.getAttribute = (name: string) =>
      name === 'src' ? 'https://example.com/dup' : outerGetAttribute(name);

    (globalThis as any).chrome.webNavigation = {
      getAllFrames: vi.fn(async () => [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        // Child listed first to prove ancestry-based matching.
        { frameId: 6, parentFrameId: 5, url: 'https://example.com/dup' },
        { frameId: 5, parentFrameId: 0, url: 'https://example.com/dup' },
      ]),
    };

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    const byId = new Map<string, any>(payload.frames.map((frame: any) => [frame.id, frame]));

    expect(byId.get('outer')).toMatchObject({ frameId: 5, parentFrameId: 0 });
    expect(byId.get('inner')).toMatchObject({ frameId: 6, parentFrameId: 5 });
    // Internal ancestry bookkeeping must not leak into the tool output.
    for (const frame of payload.frames) expect(frame).not.toHaveProperty('parentIndex');
  });

  it('resolves a nested relative src against its own document base', async () => {
    document.body.innerHTML = '<iframe id="outer"></iframe>';
    const outer = document.querySelector('#outer') as HTMLIFrameElement;
    const innerDoc = outer.contentDocument!;
    innerDoc.body.innerHTML =
      '<base href="https://example.com/frames/"><iframe id="inner" src="deep/inner"></iframe>';

    const payload = body(await pageAuditTool.execute({ action: 'frames', tabId: 1 }));
    const inner = payload.frames.find((frame: any) => frame.id === 'inner');

    expect(inner.src).toBe('https://example.com/frames/deep/inner');
    expect(inner.src).not.toBe('https://example.com/app/deep/inner');
  });
});

describe('mergeWebNavigationFrameIds', () => {
  function frameInfo(src: string): any {
    return {
      path: `iframe[src="${src}"]`,
      tag: 'iframe',
      depth: 1,
      src,
      width: 0,
      height: 0,
      visible: true,
      sameOrigin: false,
      accessible: false,
      children: 0,
    };
  }

  it('merges sibling children when auditing the top-level frame (id 0)', () => {
    const frames = [frameInfo('https://example.com/a'), frameInfo('https://example.com/b')];
    const result = mergeWebNavigationFrameIds(
      frames,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 6, parentFrameId: 0, url: 'https://example.com/a' },
        { frameId: 9, parentFrameId: 0, url: 'https://example.com/b' },
      ],
      0,
    );

    expect(result).toEqual({ matched: 2, unmatched: 0 });
    expect(frames[0].frameId).toBe(6);
    expect(frames[1].frameId).toBe(9);
  });

  it('only assigns a duplicate-URL id to a descendant of the audited frame', () => {
    const frames = [frameInfo('https://example.com/dup'), frameInfo('https://example.com/dup')];
    const result = mergeWebNavigationFrameIds(
      frames,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        // Listed first to prove matching is not decided by nav entry order.
        { frameId: 9, parentFrameId: 0, url: 'https://example.com/dup' },
        { frameId: 6, parentFrameId: 0, url: 'https://example.com/frame6' },
        { frameId: 7, parentFrameId: 6, url: 'https://example.com/dup' },
      ],
      6,
    );

    expect(result).toEqual({ matched: 1, unmatched: 1 });
    expect(frames[0].frameId).toBe(7);
    expect(frames[0].parentFrameId).toBe(6);
    // The sibling duplicate URL is skipped, never claimed by a frame in the
    // audited subtree.
    expect(frames[1].frameId).toBeUndefined();
  });

  it('ignores entries with broken or cyclic parent chains', () => {
    const frames = [
      frameInfo('https://example.com/dangling'),
      frameInfo('https://example.com/cycle'),
      frameInfo('https://example.com/ok'),
    ];
    const result = mergeWebNavigationFrameIds(
      frames,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 21, parentFrameId: 99, url: 'https://example.com/dangling' },
        { frameId: 31, parentFrameId: 32, url: 'https://example.com/cycle' },
        { frameId: 32, parentFrameId: 31, url: 'https://example.com/cycle' },
        { frameId: 22, parentFrameId: 0, url: 'https://example.com/ok' },
      ],
      0,
    );

    expect(result).toEqual({ matched: 1, unmatched: 2 });
    expect(frames[0].frameId).toBeUndefined();
    expect(frames[1].frameId).toBeUndefined();
    expect(frames[2].frameId).toBe(22);
  });

  it('maps duplicate URLs by DOM ancestry, not webNavigation order', () => {
    const frames = [frameInfo('https://example.com/dup'), frameInfo('https://example.com/dup')];
    frames[0].parentIndex = -1;
    frames[1].depth = 1;
    frames[1].parentIndex = 0;
    const result = mergeWebNavigationFrameIds(
      frames,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        // Child listed first: a naive URL-first pass would hand it to the outer
        // DOM frame and the inner frame would get the wrong id (or none).
        { frameId: 6, parentFrameId: 5, url: 'https://example.com/dup' },
        { frameId: 5, parentFrameId: 0, url: 'https://example.com/dup' },
      ],
      0,
    );

    expect(result).toEqual({ matched: 2, unmatched: 0 });
    expect(frames[0].frameId).toBe(5);
    expect(frames[1].frameId).toBe(6);
  });

  it('leaves a nested frame unmatched when its DOM parent is unmatched', () => {
    const frames = [
      frameInfo('https://example.com/parent'),
      frameInfo('https://example.com/child'),
    ];
    frames[1].depth = 1;
    frames[1].parentIndex = 0;
    const result = mergeWebNavigationFrameIds(
      frames,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 6, parentFrameId: 0, url: 'https://example.com/child' },
      ],
      0,
    );

    // The child's DOM parent has no id, so ancestry cannot be verified.
    expect(result).toEqual({ matched: 0, unmatched: 2 });
    expect(frames[1].frameId).toBeUndefined();
  });

  it('reaches a fixpoint so exact children of a loosely claimed parent match', () => {
    const frames = [
      frameInfo('https://example.com/parent?x=1'),
      frameInfo('https://example.com/dup?a=1'),
      frameInfo('https://example.com/dup?a=3'),
    ];
    frames[1].depth = 1;
    frames[1].parentIndex = 0;
    frames[2].depth = 1;
    frames[2].parentIndex = 0;

    const result = mergeWebNavigationFrameIds(
      frames,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        // Parent matches only through the origin+path fallback (query changed).
        { frameId: 5, parentFrameId: 0, url: 'https://example.com/parent?redirected=1' },
        // Children are unique by exact URL but ambiguous by origin+path alone.
        { frameId: 6, parentFrameId: 5, url: 'https://example.com/dup?a=1' },
        { frameId: 8, parentFrameId: 5, url: 'https://example.com/dup?b=2' },
        { frameId: 7, parentFrameId: 5, url: 'https://example.com/dup?a=3' },
        { frameId: 9, parentFrameId: 5, url: 'https://example.com/dup?b=4' },
      ],
      0,
    );

    // Round 1: parent is claimed loosely; children stay ambiguous. Round 2:
    // each child now has an exact parent id and matches its exact URL.
    expect(result).toEqual({ matched: 3, unmatched: 0 });
    // Unmatched webNavigation children (8, 9) are appended as synthetic
    // webNavigation-only entries so nested-OOPIF subtrees still appear.
    expect(frames.map((frame) => frame.frameId)).toEqual([5, 6, 7, 8, 9]);
    expect(frames.map((frame) => frame.parentFrameId)).toEqual([0, 5, 5, 5, 5]);
    for (const entry of frames.slice(3)) {
      expect(entry).toMatchObject({
        accessible: false,
        sameOrigin: false,
        known: false,
        discoveredVia: 'webNavigation',
      });
    }
  });

  it('requires a unique unused candidate for the origin+path fallback', () => {
    const unique = [frameInfo('https://example.com/page?x=9')];
    const first = mergeWebNavigationFrameIds(
      unique,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 5, parentFrameId: 0, url: 'https://example.com/page?redirected=1' },
      ],
      0,
    );
    expect(first).toEqual({ matched: 1, unmatched: 0 });
    expect(unique[0].frameId).toBe(5);

    const ambiguous = [frameInfo('https://example.com/page?x=9')];
    const second = mergeWebNavigationFrameIds(
      ambiguous,
      [
        { frameId: 0, parentFrameId: -1, url: 'https://example.com/app' },
        { frameId: 5, parentFrameId: 0, url: 'https://example.com/page?a=1' },
        { frameId: 6, parentFrameId: 0, url: 'https://example.com/page?b=2' },
      ],
      0,
    );
    expect(second).toEqual({ matched: 0, unmatched: 1 });
    expect(ambiguous[0].frameId).toBeUndefined();
  });
});

describe('chrome_page_audit collect', () => {
  it('collects requested fields in document order', async () => {
    document.body.innerHTML = `
      <main id="app">
        <button class="cta">Save</button>
        <a href="/next">Next</a>
      </main>`;

    const payload = body(
      await pageAuditTool.execute({
        action: 'collect',
        tabId: 1,
        selector: 'main button, main a',
        fields: ['text', 'tag', 'selector', 'href'],
      }),
    );

    expect(payload.success).toBe(true);
    expect(payload.action).toBe('collect');
    expect(payload.fields).toEqual(['text', 'tag', 'selector', 'href']);
    expect(payload.total).toBe(2);
    expect(payload.nodes).toHaveLength(2);
    expect(payload.nodes[0]).toMatchObject({ text: 'Save', tag: 'button' });
    expect(payload.nodes[0].selector).toContain('button');
    expect(payload.nodes[1].href).toBe('https://example.com/next');

    const injection = executeScript.mock.calls[executeScript.mock.calls.length - 1][0];
    expect(injection.world).toBe('ISOLATED');
  });

  it('defaults to the text field only', async () => {
    document.body.innerHTML = '<p>Hello</p>';
    const payload = body(
      await pageAuditTool.execute({ action: 'collect', tabId: 1, selector: 'p' }),
    );
    expect(payload.fields).toEqual(['text']);
    expect(payload.nodes).toEqual([{ text: 'Hello' }]);
  });

  it('returns password values and truncates long text', async () => {
    document.body.innerHTML = `
      <input id="pw" type="password" value="hunter2">
      <input id="user" type="text" value="bob">
      <p id="long">${'x'.repeat(600)}</p>`;

    const payload = body(
      await pageAuditTool.execute({
        action: 'collect',
        tabId: 1,
        selector: '#pw, #user, #long',
        fields: ['value', 'text', 'attr:value'],
      }),
    );

    expect(payload.nodes[0].value).toBe('hunter2');
    expect(payload.nodes[0]['attr:value']).toBe('hunter2');
    expect(payload.nodes[1].value).toBe('bob');
    expect(payload.nodes[2].text).toHaveLength(500);
    expect(payload.nodes[2].truncated).toBe(true);
    expect(JSON.stringify(payload)).toContain('hunter2');
  });

  it('filters by implicit role and accessible name substring', async () => {
    document.body.innerHTML = `
      <button aria-label="Save draft">Save</button>
      <button>Cancel</button>
      <a href="/save">Save link</a>`;

    const payload = body(
      await pageAuditTool.execute({
        action: 'collect',
        tabId: 1,
        role: 'button',
        nameContains: 'save',
        fields: ['name', 'role'],
      }),
    );

    expect(payload.total).toBe(1);
    expect(payload.nodes[0]).toEqual({ name: 'Save draft', role: 'button' });
  });

  it('reports state, attributes, computed styles and geometry', async () => {
    document.body.innerHTML = `
      <button id="btn" data-id="42" disabled aria-expanded="true"
        style="color: rgb(255, 0, 0)">Go</button>`;

    const payload = body(
      await pageAuditTool.execute({
        action: 'collect',
        tabId: 1,
        selector: '#btn',
        fields: ['state', 'attr:data-id', 'style:color', 'geometry', 'tag'],
      }),
    );

    const node = payload.nodes[0];
    expect(node.tag).toBe('button');
    expect(node.state).toEqual({ disabled: true, expanded: true });
    expect(node['attr:data-id']).toBe('42');
    expect(node['style:color']).toBe('rgb(255, 0, 0)');
    expect(node.geometry).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('scopes to within and caps nodes while reporting the total', async () => {
    document.body.innerHTML = `
      <div id="scope">${Array.from({ length: 5 }, (_, index) => `<span>${index}</span>`).join('')}</div>
      <span>outside</span>`;

    const payload = body(
      await pageAuditTool.execute({
        action: 'collect',
        tabId: 1,
        within: '#scope',
        selector: 'span',
        limit: 2,
      }),
    );

    expect(payload.total).toBe(5);
    expect(payload.nodes).toHaveLength(2);
    expect(payload.truncated).toBe(true);
    expect(payload.within).toBe('#scope');
  });

  it('rejects invalid selectors and empty subtrees', async () => {
    const invalid = await pageAuditTool.execute({ action: 'collect', tabId: 1, selector: '[[' });
    expect(invalid.isError).toBe(true);
    expect((invalid.content[0] as any).text).toMatch(/Invalid selector/);

    const missing = await pageAuditTool.execute({
      action: 'collect',
      tabId: 1,
      within: '#missing',
    });
    expect(missing.isError).toBe(true);
    expect((missing.content[0] as any).text).toMatch(/matched no element/);
  });
});

describe('snapshot storage budget', () => {
  function nodeWith(textBytes: number): StoredSnapshot['nodes'] {
    return [{ path: 'body', tag: 'body', text: 'x'.repeat(textBytes), children: 0 }];
  }

  function snapshot(index: number, textBytes: number): StoredSnapshot {
    return {
      id: `snap_${index}`,
      name: `s${index}`,
      createdAt: index,
      hash: `${index}`,
      nodeCount: 1,
      truncated: false,
      nodes: nodeWith(textBytes),
    };
  }

  it('drops the oldest snapshot when the 1 MB budget is exceeded', () => {
    const list = [snapshot(4, 400_000), snapshot(3, 400_000), snapshot(2, 400_000)];
    const fitted = fitSnapshots(list);
    expect(fitted.length).toBeLessThan(3);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
  });

  it('rejects a single snapshot larger than the budget', () => {
    expect(() => fitSnapshots([snapshot(1, MAX_SNAPSHOT_BYTES + 1)])).toThrow(/session cap/);
  });
});

describe('chrome_page_audit focus', () => {
  const originalOffsetParent = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    'offsetParent',
  );

  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get() {
        return this.parentElement;
      },
    });
  });

  afterAll(() => {
    if (originalOffsetParent) {
      Object.defineProperty(HTMLElement.prototype, 'offsetParent', originalOffsetParent);
    } else {
      delete (HTMLElement.prototype as any).offsetParent;
    }
  });

  let hasFocusSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // jsdom has no focused document; active-tab behavior is stubbed here.
    hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    hasFocusSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  // Focus styling is simulated as a delta: `ringIds` paint only while the
  // element is the active element, `staticOutlineIds` always paint (no delta),
  // `staticShadowIds` carry a permanent box-shadow unrelated to focus, and
  // `borderRingIds` express their focus ring through border-bottom only.
  function mockStyles(
    options:
      | string[]
      | {
          ringIds?: string[];
          staticOutlineIds?: string[];
          staticShadowIds?: string[];
          borderRingIds?: string[];
        } = {},
  ) {
    const config = Array.isArray(options) ? { ringIds: options } : options;
    const ringIds = config.ringIds ?? [];
    const staticOutlineIds = config.staticOutlineIds ?? [];
    const staticShadowIds = config.staticShadowIds ?? [];
    const borderRingIds = config.borderRingIds ?? [];
    const mock = (el: Element) => {
      const ringed = ringIds.includes(el.id) && document.activeElement === el;
      const outlined = staticOutlineIds.includes(el.id);
      const solid = ringed || outlined;
      const borderRinged = borderRingIds.includes(el.id) && document.activeElement === el;
      return {
        display: el.hasAttribute('data-hidden') ? 'none' : 'block',
        visibility: el.hasAttribute('data-invisible') ? 'hidden' : 'visible',
        position: 'static',
        outlineStyle: solid ? 'solid' : 'none',
        outlineWidth: solid ? '2px' : '0px',
        outlineColor: 'rgb(0, 128, 255)',
        outlineOffset: solid ? '2px' : '0px',
        boxShadow: staticShadowIds.includes(el.id) ? 'rgb(0, 0, 0) 0px 0px 4px 1px' : 'none',
        borderTopWidth: '0px',
        borderTopStyle: 'none',
        borderTopColor: 'rgb(0, 0, 0)',
        borderRightWidth: '0px',
        borderRightStyle: 'none',
        borderRightColor: 'rgb(0, 0, 0)',
        borderBottomWidth: borderRinged ? '3px' : '0px',
        borderBottomStyle: borderRinged ? 'solid' : 'none',
        borderBottomColor: 'rgb(0, 0, 0)',
        borderLeftWidth: '0px',
        borderLeftStyle: 'none',
        borderLeftColor: 'rgb(0, 0, 0)',
        backgroundColor: 'rgba(0, 0, 0, 0)',
        color: 'rgb(0, 0, 0)',
        textDecorationLine: 'none',
        filter: 'none',
        transform: 'none',
      } as unknown as CSSStyleDeclaration;
    };
    vi.stubGlobal('getComputedStyle', mock);
    vi.stubGlobal('scrollTo', vi.fn());
  }

  it('orders positive tabindex first, then natural DOM order, excluding -1', async () => {
    document.body.innerHTML = `
      <button id="b1">Alpha</button>
      <a href="#x" id="l1">Link</a>
      <div id="p5" tabindex="5">Pos5</div>
      <div id="p2" tabindex="2">Pos2</div>
      <input id="in1" name="q">
      <div id="neg" tabindex="-1">Neg</div>
      <div id="ce" contenteditable="true">Editable</div>
      <div id="rb" role="button" tabindex="0">RoleBtn</div>
      <audio id="au" controls></audio>
      <summary id="sum">Summary</summary>
    `;
    mockStyles();
    const onClick = vi.fn();
    document.getElementById('b1')!.addEventListener('click', onClick);

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    expect(payload.success).toBe(true);
    expect(payload.action).toBe('focus');
    expect(payload.documentHasFocus).toBe(true);
    expect(payload.candidates.map((node: any) => node.selectorPath)).toEqual([
      '#p2',
      '#p5',
      '#b1',
      '#l1',
      '#in1',
      '#ce',
      '#rb',
      '#au',
      '#sum',
    ]);
    expect(payload.candidates.map((node: any) => node.tabIndex)).toEqual([
      2, 5, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(payload.candidates[0].index).toBe(0);
    expect(payload.candidates[8].index).toBe(8);
    expect(payload.candidates.find((node: any) => node.selectorPath === '#rb').role).toBe('button');
    for (const node of payload.candidates) {
      expect(node.name.length).toBeLessThanOrEqual(120);
      expect(node.selectorPath.length).toBeLessThanOrEqual(200);
    }
    expect(payload.summary).toMatchObject({
      total: 9,
      tabbable: 9,
      positiveTabIndex: 2,
      hiddenFocusable: 0,
    });
    expect(payload.warnings.join(' ')).toMatch(/positive tabindex/i);
    expect(payload.truncated).toBe(false);
    // Probing focus must not click or invoke handlers.
    expect(onClick).not.toHaveBeenCalled();
  });

  it('excludes disabled, inert, aria-hidden and hidden elements', async () => {
    document.body.innerHTML = `
      <button id="ok">Ok</button>
      <button id="dis" disabled>Disabled</button>
      <div id="inertwrap" inert><button id="inertbtn">Inert</button></div>
      <div aria-hidden="true"><button id="ah">AriaHidden</button></div>
      <button id="hid" data-hidden>DisplayNone</button>
      <div id="neg" tabindex="-1">Neg</div>
      <div id="custom" role="checkbox" tabindex="0">Custom</div>
    `;
    mockStyles();

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    expect(payload.candidates.map((node: any) => node.selectorPath)).toEqual(['#ok', '#custom']);
    expect(payload.summary.total).toBe(6);
    expect(payload.summary.tabbable).toBe(2);
    expect(payload.summary.hiddenFocusable).toBe(3);
  });

  it('caps candidates at maxNodes, reports the total and marks truncation', async () => {
    document.body.innerHTML = Array.from(
      { length: 5 },
      (_, index) => `<button id="f${index}">F${index}</button>`,
    ).join('');
    mockStyles();

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1, maxNodes: 2 }));
    expect(payload.candidates).toHaveLength(2);
    expect(payload.total).toBe(5);
    expect(payload.summary.tabbable).toBe(5);
    expect(payload.truncated).toBe(true);

    await pageAuditTool.execute({ action: 'focus', tabId: 1, maxNodes: 5000 });
    const injection = executeScript.mock.calls[executeScript.mock.calls.length - 1][0];
    expect(injection.args[1]).toBe(1000);
  });

  it('detects a focus-induced indicator and restores the previous focus', async () => {
    document.body.innerHTML = `
      <div id="prev" tabindex="-1">Prev</div>
      <button id="ring">Ring</button>
      <button id="plain">Plain</button>
    `;
    mockStyles(['ring']);
    const prev = document.getElementById('prev') as HTMLElement;
    prev.focus();

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    const ring = payload.candidates.find((node: any) => node.selectorPath === '#ring');
    const plain = payload.candidates.find((node: any) => node.selectorPath === '#plain');
    // A focus-induced outline change is a real indicator.
    expect(ring.indicator).toBe(true);
    expect(ring.styles.outlineStyle).toBe('solid');
    // With no style delta and no proof of :focus-visible, the audit must not
    // claim the indicator is missing.
    expect(plain.indicator).toBe('unknown');
    expect(payload.summary.missingIndicator).toBe(0);
    expect((document.activeElement as HTMLElement).id).toBe('prev');
    expect((document.activeElement as HTMLElement).id).not.toBe('ring');
  });

  it('does not count a static box-shadow as a focus indicator', async () => {
    document.body.innerHTML = `<button id="shadow">Shadow</button>`;
    mockStyles({ staticShadowIds: ['shadow'] });

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    const shadow = payload.candidates.find((node: any) => node.selectorPath === '#shadow');
    // The box-shadow is present both before and after focus, so it proves
    // nothing; the audit must not report a focus ring.
    expect(shadow.indicator).not.toBe(true);
    expect(shadow.indicator).toBe('unknown');
    expect(shadow.styles.boxShadow).toContain('4px');
    expect(payload.summary.missingIndicator).toBe(0);
  });

  it('detects a focus ring expressed only through an expanded delta property', async () => {
    document.body.innerHTML = `<button id="border">Border</button>`;
    // Only border-bottom changes on focus; outline/shadow/background do not.
    mockStyles({ borderRingIds: ['border'] });

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    const border = payload.candidates.find((node: any) => node.selectorPath === '#border');
    expect(border.indicator).toBe(true);
    // The output preview stays bounded to the top border; the delta itself was
    // detected through border-bottom.
    expect(border.styles.outlineStyle).toBe('none');
    expect(border.styles.border).toBe('0px none rgb(0, 0, 0)');
  });

  it('reads every pre-focus baseline with nothing focused (sibling and :focus-within CSS)', async () => {
    document.body.innerHTML = `
      <button id="prev">Prev</button>
      <button id="sibling-target">Sibling</button>
      <div id="wrap"><button id="inside">Inside</button></div>
      <button id="within-target">Within</button>
    `;
    // Simulate `#prev:focus ~ #sibling-target { outline }` and
    // `#wrap:focus-within ~ #within-target { outline }`. A one-pass audit would
    // read these "before" styles while the previous candidate still had focus.
    vi.stubGlobal('getComputedStyle', (el: Element) => {
      const active = document.activeElement;
      const wrap = document.getElementById('wrap');
      const siblingHighlight = el.id === 'sibling-target' && active?.id === 'prev';
      const withinHighlight =
        el.id === 'within-target' && !!wrap && !!active && active !== el && wrap.contains(active);
      const highlighted = siblingHighlight || withinHighlight;
      return {
        display: 'block',
        visibility: 'visible',
        position: 'static',
        outlineStyle: highlighted ? 'solid' : 'none',
        outlineWidth: highlighted ? '2px' : '0px',
        outlineColor: 'rgb(0, 128, 255)',
        outlineOffset: highlighted ? '2px' : '0px',
        boxShadow: 'none',
        borderTopWidth: '0px',
        borderTopStyle: 'none',
        borderTopColor: 'rgb(0, 0, 0)',
        borderRightWidth: '0px',
        borderRightStyle: 'none',
        borderRightColor: 'rgb(0, 0, 0)',
        borderBottomWidth: '0px',
        borderBottomStyle: 'none',
        borderBottomColor: 'rgb(0, 0, 0)',
        borderLeftWidth: '0px',
        borderLeftStyle: 'none',
        borderLeftColor: 'rgb(0, 0, 0)',
        backgroundColor: 'rgba(0, 0, 0, 0)',
        color: 'rgb(0, 0, 0)',
        textDecorationLine: 'none',
        filter: 'none',
        transform: 'none',
      } as unknown as CSSStyleDeclaration;
    });
    vi.stubGlobal('scrollTo', vi.fn());

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    const sibling = payload.candidates.find((node: any) => node.selectorPath === '#sibling-target');
    const within = payload.candidates.find((node: any) => node.selectorPath === '#within-target');
    // The neutral baseline removes the contamination; no false focus rings and
    // no false missing-indicator findings.
    expect(sibling.indicator).toBe('unknown');
    expect(within.indicator).toBe('unknown');
    expect(sibling.styles.outlineStyle).toBe('none');
    expect(within.styles.outlineStyle).toBe('none');
    expect(payload.summary.missingIndicator).toBe(0);
  });

  it('reports a genuinely missing indicator when :focus-visible matches without a delta', async () => {
    vi.stubGlobal('CSS', { supports: () => true });
    document.body.innerHTML = `<button id="plain">Plain</button>`;
    mockStyles();

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    const plain = payload.candidates.find((node: any) => node.selectorPath === '#plain');
    expect(plain.focusVisible).toBe(true);
    expect(plain.indicator).toBe(false);
    expect(payload.summary.missingIndicator).toBe(1);
  });

  it('detects a :focus-visible-only style because focus forces the pseudo-class', async () => {
    vi.stubGlobal('CSS', { supports: () => true });
    document.body.innerHTML = `<button id="fv">Focus Visible</button>`;
    mockStyles(['fv']);

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1 }));

    const fv = payload.candidates.find((node: any) => node.selectorPath === '#fv');
    expect(fv.focusVisible).toBe(true);
    expect(fv.indicator).toBe(true);
  });

  it('returns focus to the body after auditing an initially unfocused page', async () => {
    document.body.innerHTML = `<button id="a">A</button><button id="b">B</button>`;
    mockStyles(['a']);

    await pageAuditTool.execute({ action: 'focus', tabId: 1 });

    expect(document.activeElement).toBe(document.body);
  });

  it('routes to the requested frame and defaults frameId to the target tab', async () => {
    document.body.innerHTML = `<button id="a">A</button>`;
    mockStyles();

    const payload = body(await pageAuditTool.execute({ action: 'focus', tabId: 1, frameId: 7 }));
    const injected = executeScript.mock.calls[executeScript.mock.calls.length - 1][0];
    expect(injected.target).toEqual({ tabId: 1, frameIds: [7] });
    expect(payload.frameId).toBe(7);

    await pageAuditTool.execute({ action: 'focus', tabId: 1 });
    const defaulted = executeScript.mock.calls[executeScript.mock.calls.length - 1][0];
    expect(defaulted.target).toEqual({ tabId: 1 });
  });

  it('returns a clear error when the frame is inaccessible', async () => {
    executeScript.mockRejectedValueOnce(new Error('No frame with id 9'));
    const result = await pageAuditTool.execute({ action: 'focus', tabId: 1, frameId: 9 });
    expect(result.isError).toBe(true);
    const text = (result.content[0] as { text: string }).text;
    expect(text).toContain('Cannot audit tab 1');
    expect(text).toContain('cross-origin frame');
  });

  it('reports an unmatched scope selector without throwing', async () => {
    document.body.innerHTML = `<button id="a">A</button>`;
    mockStyles();
    const result = await pageAuditTool.execute({
      action: 'focus',
      tabId: 1,
      scope: '#does-not-exist',
    });
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toBe('Scope selector matched no element');
  });

  // Regression for the shipped-build failure: `chrome.scripting.executeScript`
  // serializes the function source, so any module-scope identifier inside
  // `pageFocusAudit` becomes a free identifier in the page. Execute the actual
  // serialized source in a fresh jsdom realm instead of calling it from this
  // module scope (where module constants would still resolve).
  const serializedFixture = `
    <a id="link" href="#x">Link</a>
    <button id="btn">Button</button>
    <input id="input" name="q">
    <div id="pos" tabindex="5">Pos</div>
    <div id="hiddenwrap" hidden><button id="hiddenbtn">Hidden</button></div>
    <div aria-hidden="true"><button id="ariabtn">Aria</button></div>
  `;

  function runSerializedFocus(hasFocus: boolean) {
    const dom = new JSDOM(`<!doctype html><html><body>${serializedFixture}</body></html>`, {
      runScripts: 'outside-only',
    });
    const win = dom.window as unknown as Window &
      typeof globalThis & { eval: (code: string) => any };
    Object.defineProperty(win.HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get() {
        return (this as HTMLElement).parentElement;
      },
    });
    win.document.hasFocus = () => hasFocus;
    (win as unknown as { scrollTo: () => void }).scrollTo = () => {};
    const focusSpy = vi.spyOn(win.HTMLElement.prototype, 'focus');
    let result: any;
    expect(() => {
      result = win.eval(`(${pageFocusAudit.toString()})()`);
    }).not.toThrow();
    return { dom, win, focusSpy, result };
  }

  it('runs its serialized source in a page realm without free identifiers', () => {
    const { dom, result } = runSerializedFocus(true);
    try {
      expect(result).toBeTruthy();
      expect(result.ok).toBe(true);
      expect(result.documentHasFocus).toBe(true);
      expect(Array.isArray(result.candidates)).toBe(true);
      expect(result.candidates.map((node: any) => node.selectorPath)).toEqual([
        '#pos',
        '#link',
        '#btn',
        '#input',
      ]);
      expect(result.summary).toMatchObject({
        total: 6,
        tabbable: 4,
        positiveTabIndex: 1,
        hiddenFocusable: 2,
      });
      for (const candidate of result.candidates) {
        expect(typeof candidate.name).toBe('string');
        expect(['boolean', 'string']).toContain(typeof candidate.indicator);
      }
    } finally {
      dom.window.close();
    }
  });

  it('returns focus to the body in a fresh page realm (subframe-style document)', () => {
    const { dom, win, result } = runSerializedFocus(true);
    try {
      expect(result.ok).toBe(true);
      expect(result.documentHasFocus).toBe(true);
      // Nothing was focused before the audit, so it must not leave the last
      // probed element focused.
      expect(win.document.activeElement).toBe(win.document.body);
    } finally {
      dom.window.close();
    }
  });

  it('marks indicators unknown and never probes focus on an inactive document', () => {
    const { dom, focusSpy, result } = runSerializedFocus(false);
    try {
      expect(result.ok).toBe(true);
      expect(result.documentHasFocus).toBe(false);
      expect(result.candidates).toHaveLength(4);
      for (const candidate of result.candidates) {
        expect(candidate.indicator).toBe('unknown');
        expect(candidate.focusVisible).toBeNull();
      }
      expect(result.summary.missingIndicator).toBe(0);
      expect(result.warnings.join(' ')).toContain('document_not_focused');
      expect(focusSpy).not.toHaveBeenCalled();
    } finally {
      dom.window.close();
    }
  });
});
