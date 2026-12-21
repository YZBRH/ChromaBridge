// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clearTechSnapshot: vi.fn(async () => undefined),
  getTechSnapshot: vi.fn(async () => null as any),
  scanTab: vi.fn(async () => ({ started: true, via: 'test' })),
  loadToolkitSettings: vi.fn(async () => ({}) as any),
  getToolkitSettings: vi.fn(() => ({}) as any),
  saveToolkitSettings: vi.fn(async () => ({})),
  scheduleToolkitApply: vi.fn(async () => ({})),
  getDnrStatus: vi.fn(() => ({})),
  proxyStatus: vi.fn(async () => ({
    mode: 'direct',
    levelOfControl: 'controlled_by_this_extension',
  })),
  testProxy: vi.fn(async () => ({})),
  webrtcStatus: vi.fn(async () => ({})),
  sendCommand: vi.fn(async (_tabId: number, method: string) => {
    if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
    if (method === 'DOM.querySelector') return { nodeId: 2 };
    if (method === 'CSS.getComputedStyleForNode') return { computedStyle: [] };
    if (method === 'CSS.getMatchedStylesForNode') {
      return {
        matchedCSSRules: Array.from({ length: 25 }, (_, i) => ({
          rule: {
            origin: 'regular',
            selectorList: { selectors: [{ text: `.rule-${i}` }] },
            style: {
              cssProperties: [
                { name: 'color', value: 'red' },
                { name: 'margin', value: '0px' },
              ],
            },
          },
        })),
        inlineStyle: { cssProperties: [{ name: 'display', value: 'block' }] },
        inherited: [],
      };
    }
    if (method === 'DOM.describeNode') {
      return { node: { nodeName: 'DIV', attributes: ['id', 'x'] } };
    }
    return {};
  }),
}));

vi.mock('@/utils/cdp-session-manager', () => ({
  cdpSessionManager: {
    attach: vi.fn(async () => undefined),
    detach: vi.fn(async () => undefined),
    sendCommand: mocks.sendCommand,
    withSession: vi.fn(async (_tabId: number, _owner: string, fn: () => any) => fn()),
  },
}));
vi.mock('@/entrypoints/background/toolkit/tech', () => ({
  clearTechSnapshot: mocks.clearTechSnapshot,
  getTechSnapshot: mocks.getTechSnapshot,
  scanTab: mocks.scanTab,
}));
vi.mock('@/entrypoints/background/toolkit/settings', () => ({
  getToolkitSettings: mocks.getToolkitSettings,
  loadToolkitSettings: mocks.loadToolkitSettings,
}));
vi.mock('@/entrypoints/background/toolkit', () => ({
  saveToolkitSettings: mocks.saveToolkitSettings,
  scheduleToolkitApply: mocks.scheduleToolkitApply,
}));
vi.mock('@/entrypoints/background/toolkit/dnr', () => ({
  getDnrStatus: mocks.getDnrStatus,
}));
vi.mock('@/entrypoints/background/toolkit/proxy', () => ({
  proxyStatus: mocks.proxyStatus,
  testProxy: mocks.testProxy,
}));
vi.mock('@/entrypoints/background/toolkit/webrtc', () => ({
  webrtcStatus: mocks.webrtcStatus,
}));

import {
  getCssStylesTool,
  ruleSummary,
} from '../../entrypoints/background/tools/browser/css-styles';
import { detectTechTool, proxyTool } from '../../entrypoints/background/tools/browser/web-toolkit';

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  (globalThis as any).chrome = {
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url: 'https://example.com/' })),
      query: vi.fn(async () => [{ id: 1, url: 'https://example.com/', active: true }]),
    },
    storage: { session: { get: vi.fn(async () => ({})), set: vi.fn(), remove: vi.fn() } },
    runtime: { getURL: vi.fn((p: string) => p) },
  };
});

describe('chrome_get_css_styles compaction', () => {
  it('ruleSummary omits properties by default and includes them on request', () => {
    const entry = {
      rule: {
        origin: 'regular',
        selectorList: { selectors: [{ text: '.a' }] },
        style: { cssProperties: [{ name: 'color', value: 'red' }] },
      },
    };

    const compact = ruleSummary(entry as any);
    expect(compact).toEqual({
      selector: '.a',
      origin: 'regular',
      propertyCount: 1,
    });

    const full = ruleSummary(entry as any, false, true);
    expect(full.properties).toEqual([{ name: 'color', value: 'red' }]);
  });

  it('defaults to 20 matched rules without properties', async () => {
    const res = await getCssStylesTool.execute({ selector: '#x', tabId: 1 });
    const payload = body(res);

    expect(payload.matchedRules).toHaveLength(20);
    expect(payload.matchedRules[0]).toEqual({
      selector: '.rule-0',
      origin: 'regular',
      propertyCount: 2,
    });
    expect(payload.matchedRules[0]).not.toHaveProperty('properties');
    // computed / inlineStyle unchanged
    expect(payload.inlineStyle).toEqual([{ name: 'display', value: 'block' }]);
  });

  it('includeRuleProperties=true adds property arrays', async () => {
    const res = await getCssStylesTool.execute({
      selector: '#x',
      tabId: 1,
      includeRuleProperties: true,
      maxRules: 2,
    });
    const payload = body(res);

    expect(payload.matchedRules).toHaveLength(2);
    expect(payload.matchedRules[0].properties).toEqual([
      { name: 'color', value: 'red' },
      { name: 'margin', value: '0px' },
    ]);
  });
});

describe('chrome_detect_tech compaction', () => {
  const snapshot = {
    tabId: 1,
    url: 'https://example.com/',
    time: 1700000000000,
    documentId: 'doc-1',
    detections: [
      {
        name: 'React',
        confidence: 100,
        version: '18',
        categories: ['JavaScript frameworks'],
        description: 'A JS library',
        website: 'https://react.dev',
        icon: 'react.svg',
      },
      {
        name: 'Nginx',
        confidence: 90,
        categories: ['Web servers'],
        description: 'Web server',
        website: 'https://nginx.org',
        icon: 'nginx.svg',
      },
    ],
  };

  beforeEach(() => {
    mocks.getTechSnapshot.mockResolvedValue(snapshot);
  });

  it('returns detections once and strips the nested snapshot copy', async () => {
    const res = await detectTechTool.execute({ action: 'get', tabId: 1 });
    const payload = body(res);

    expect(payload.detections).toHaveLength(2);
    expect(payload.snapshot).not.toHaveProperty('detections');
    expect(payload.url).toBe(snapshot.url);
    expect(payload.time).toBe(snapshot.time);
    expect(payload.detail).toBe('summary');
    // summary keeps only core fields
    expect(payload.detections[0]).toEqual({
      name: 'React',
      confidence: 100,
      version: '18',
      categories: ['JavaScript frameworks'],
    });
    expect(payload.detections[0]).not.toHaveProperty('description');
  });

  it('detail=full adds description/website/icon', async () => {
    const res = await detectTechTool.execute({ action: 'get', tabId: 1, detail: 'full' });
    const payload = body(res);

    expect(payload.detail).toBe('full');
    expect(payload.detections[0]).toMatchObject({
      name: 'React',
      description: 'A JS library',
      website: 'https://react.dev',
      icon: 'react.svg',
    });
  });
});

describe('chrome_proxy status compaction', () => {
  const settings = {
    proxy: {
      enabled: true,
      activeProfileId: 'p1',
      activePoolId: 'pool1',
      profiles: [{ id: 'p1', name: 'P', host: 'h', port: 1, password: 'secret' }],
      rules: [{ id: 'r1' }, { id: 'r2' }],
      chains: [{ id: 'c1', hops: [{ password: 'hop-secret' }] }],
      pools: [
        {
          id: 'pool1',
          fofaKey: 'fofa-secret',
          members: [{ url: 'socks5://user:pass@host:1080' }],
        },
      ],
    },
  };

  beforeEach(() => {
    mocks.loadToolkitSettings.mockResolvedValue(settings);
  });

  it('returns a compact status by default', async () => {
    const res = await proxyTool.execute({ action: 'status' });
    const payload = body(res);

    expect(payload.enabled).toBe(true);
    expect(payload.activeProfileId).toBe('p1');
    expect(payload.activePoolId).toBe('pool1');
    expect(payload.counts).toEqual({ profiles: 1, rules: 2, chains: 1, pools: 1 });
    expect(payload.bridgeProtected).toBe(true);
    expect(payload.status).toBeTruthy();
    expect(payload).not.toHaveProperty('settings');
  });

  it('includeSettings=true returns the raw full snapshot', async () => {
    const res = await proxyTool.execute({ action: 'status', includeSettings: true });
    const payload = body(res);

    expect(payload.settings.profiles[0].password).toBe('secret');
    expect(payload.settings.chains[0].hops[0].password).toBe('hop-secret');
    expect(payload.settings.pools[0].fofaKey).toBe('fofa-secret');
    expect(payload.settings.pools[0].members[0].url).toBe('socks5://user:pass@host:1080');
  });
});
