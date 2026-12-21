// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../entrypoints/background/element-marker/element-marker-storage', () => ({
  listMarkersForUrl: vi.fn(async () => []),
}));

import { readPageTool } from '../../entrypoints/background/tools/browser/read-page';

let chromeMock: any;
let treeResponse: any;
let sentMessages: any[];
let messageOptions: any[];

function makeTree(lineCount: number, overrides: Record<string, any> = {}): any {
  const pageContent = Array.from({ length: lineCount }, (_, i) => `- item ${i + 1}`).join('\n');
  return {
    success: true,
    pageContent,
    refMap: [{ ref: 'ref_1' }, { ref: 'ref_2' }, { ref: 'ref_3' }],
    viewport: { width: 800, height: 600, dpr: 1 },
    stats: { processed: lineCount, included: lineCount, durationMs: 3 },
    ...overrides,
  };
}

function parse(result: any): any {
  return JSON.parse((result.content[0] as any).text);
}

beforeEach(() => {
  treeResponse = makeTree(500);
  sentMessages = [];
  messageOptions = [];

  chromeMock = {
    tabs: {
      get: vi.fn(async (id: number) => ({
        id,
        windowId: 1,
        active: true,
        status: 'complete',
        url: 'https://example.com/',
        title: 'Example',
      })),
      query: vi.fn(async () => [
        { id: 10, windowId: 1, active: true, url: 'https://example.com/', title: 'Example' },
      ]),
      sendMessage: vi.fn(async (_tabId: number, message: any, options?: any) => {
        sentMessages.push(message);
        messageOptions.push(options);
        if (message?.action?.endsWith('_ping')) return { status: 'pong' };
        if (message?.action === 'generateAccessibilityTree') return treeResponse;
        if (message?.action === 'getInteractiveElements') return { success: false };
        return { success: false, error: 'unexpected action' };
      }),
    },
    scripting: { executeScript: vi.fn().mockResolvedValue([{ result: {} }]) },
    storage: {
      local: { get: vi.fn().mockResolvedValue({}), set: vi.fn(), remove: vi.fn() },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    runtime: {
      id: 'test-extension-id',
      getPlatformInfo: vi.fn().mockResolvedValue({ os: 'linux', arch: 'x86-64' }),
    },
  };
  (globalThis as any).chrome = chromeMock;
});

describe('chrome_read_page line window', () => {
  it('returns the first 300 lines by default with pagination metadata', async () => {
    const payload = parse(await readPageTool.execute({}));

    expect(payload.success).toBe(true);
    const treeMessageIndex = sentMessages.findIndex(
      (m) => m?.action === 'generateAccessibilityTree',
    );
    expect(treeMessageIndex).toBeGreaterThanOrEqual(0);
    expect(messageOptions[treeMessageIndex]).toMatchObject({ frameId: 0 });
    expect(payload.totalLines).toBe(500);
    expect(payload.shownLines).toBe(300);
    expect(payload.offset).toBe(0);
    expect(payload.nextOffset).toBe(300);
    expect(payload.truncated).toBe(true);
    expect(payload.pageContent.split('\n')).toHaveLength(300);
    expect(payload.pageContent.startsWith('- item 1\n')).toBe(true);
    expect(payload.pageContent.endsWith('- item 300')).toBe(true);
    expect(typeof payload.hint).toBe('string');
    expect(payload.hint).toContain('offset=300');
  });

  it('honours offset and stops when the remainder fits', async () => {
    const payload = parse(await readPageTool.execute({ offset: 300 }));

    expect(payload.totalLines).toBe(500);
    expect(payload.shownLines).toBe(200);
    expect(payload.offset).toBe(300);
    expect(payload.nextOffset).toBeNull();
    expect(payload.truncated).toBe(false);
    expect(payload.hint).toBeUndefined();
    expect(payload.pageContent.startsWith('- item 301')).toBe(true);
  });

  it('windows with an explicit maxLines and offset', async () => {
    const payload = parse(await readPageTool.execute({ maxLines: 100, offset: 50 }));

    expect(payload.shownLines).toBe(100);
    expect(payload.offset).toBe(50);
    expect(payload.nextOffset).toBe(150);
    expect(payload.truncated).toBe(true);
    expect(payload.pageContent.startsWith('- item 51')).toBe(true);
    expect(payload.pageContent.endsWith('- item 150')).toBe(true);
  });

  it('full=true disables the line window', async () => {
    const payload = parse(await readPageTool.execute({ full: true }));

    expect(payload.totalLines).toBe(500);
    expect(payload.shownLines).toBe(500);
    expect(payload.truncated).toBe(false);
    expect(payload.nextOffset).toBeNull();
    expect(payload.pageContent.split('\n')).toHaveLength(500);
  });

  it('maxLines=0 disables the line window', async () => {
    const payload = parse(await readPageTool.execute({ maxLines: 0 }));

    expect(payload.shownLines).toBe(500);
    expect(payload.truncated).toBe(false);
    expect(payload.pageContent.split('\n')).toHaveLength(500);
  });

  it('clamps an offset beyond the end to an empty window', async () => {
    const payload = parse(await readPageTool.execute({ offset: 9999 }));

    expect(payload.shownLines).toBe(0);
    expect(payload.offset).toBe(500);
    expect(payload.pageContent).toBe('');
    expect(payload.truncated).toBe(false);
    expect(payload.nextOffset).toBeNull();
  });

  it('keeps explicit refId calls bounded and preserves focus metadata', async () => {
    const payload = parse(await readPageTool.execute({ refId: 'ref_1' }));

    expect(payload.focus).toEqual({ refId: 'ref_1', found: true });
    expect(payload.shownLines).toBe(300);
    expect(payload.nextOffset).toBe(300);
    expect(payload.refMapCount).toBe(3);
  });

  it('keeps explicit depth calls bounded', async () => {
    const payload = parse(await readPageTool.execute({ depth: 2 }));

    expect(payload.depth).toBe(2);
    expect(payload.shownLines).toBe(300);
    expect(payload.totalLines).toBe(500);
  });

  it('drops constant tips and null/empty envelope fields', async () => {
    const payload = parse(await readPageTool.execute({}));

    expect(payload.tips).toBeUndefined();
    expect(payload.depth).toBeUndefined();
    expect(payload.focus).toBeUndefined();
    expect(payload.markedElements).toBeUndefined();
    expect(payload.elements).toBeUndefined();
    expect(payload.count).toBeUndefined();
    expect(payload.fallbackUsed).toBeUndefined();
    expect(payload.fallbackSource).toBeUndefined();
    expect(payload.reason).toBeUndefined();
    // Contract fields stay present
    expect(payload.success).toBe(true);
    expect(payload.filter).toBe('all');
    expect(payload.viewport).toEqual({ width: 800, height: 600, dpr: 1 });
    expect(payload.stats).toEqual({ processed: 500, included: 500, durationMs: 3 });
    expect(payload.refMapCount).toBe(3);
    expect(payload.sparse).toBe(false);
  });

  it('rejects invalid maxLines/offset values', async () => {
    const badMax = await readPageTool.execute({ maxLines: -1 });
    expect(badMax.isError).toBe(true);
    expect((badMax.content[0] as any).text).toMatch(/maxLines/);

    const badOffset = await readPageTool.execute({ offset: 1.5 });
    expect(badOffset.isError).toBe(true);
    expect((badOffset.content[0] as any).text).toMatch(/offset/);
  });

  it('keeps elements/count when the fallback path is used', async () => {
    treeResponse = { success: false };
    chromeMock.tabs.sendMessage.mockImplementation(async (_tabId: number, message: any) => {
      if (message?.action?.endsWith('_ping')) return { status: 'pong' };
      if (message?.action === 'generateAccessibilityTree') return treeResponse;
      if (message?.action === 'getInteractiveElements') {
        return {
          success: true,
          elements: Array.from({ length: 40 }, (_, i) => ({
            type: 'button',
            text: `Button ${i + 1}`,
            selector: `#b${i + 1}`,
          })),
        };
      }
      return { success: false };
    });

    const payload = parse(await readPageTool.execute({}));

    expect(payload.fallbackUsed).toBe(true);
    expect(payload.fallbackSource).toBe('get_interactive_elements');
    expect(payload.count).toBe(40);
    expect(payload.elements).toHaveLength(40);
    expect(payload.shownLines).toBe(40);
    expect(payload.truncated).toBe(false);
  });
});

describe('chrome_read_page helper window handoff', () => {
  function treeMessage(): any {
    return sentMessages.find((m) => m?.action === 'generateAccessibilityTree');
  }

  it('sends the default window and fast-path flag to the helper', async () => {
    await readPageTool.execute({});

    expect(treeMessage()).toMatchObject({
      filter: null,
      maxLines: 300,
      offset: 0,
      full: false,
      fastPath: true,
    });
  });

  it('passes explicit offset/maxLines through without the fast path', async () => {
    await readPageTool.execute({ offset: 120, maxLines: 40 });

    expect(treeMessage()).toMatchObject({
      maxLines: 40,
      offset: 120,
      full: false,
      fastPath: false,
    });
  });

  it('passes full:true as an unbounded traversal', async () => {
    await readPageTool.execute({ full: true });

    expect(treeMessage()).toMatchObject({
      maxLines: 0,
      offset: 0,
      full: true,
      fastPath: false,
    });
  });

  it('uses helper window metadata verbatim instead of re-slicing content', async () => {
    // If the handler windowed this 100-line, offset=400 payload again it would
    // clamp the offset to the end and return an empty window.
    const pageContent = Array.from({ length: 100 }, (_, i) => `- item ${401 + i}`).join('\n');
    treeResponse = {
      success: true,
      windowed: true,
      pageContent,
      totalLines: 500,
      shownLines: 100,
      offset: 400,
      truncated: false,
      nextOffset: null,
      refMap: [{ ref: 'ref_9' }],
      viewport: { width: 800, height: 600, dpr: 1 },
      stats: { processed: 500, included: 500, durationMs: 4 },
    };

    const payload = parse(await readPageTool.execute({ offset: 400, maxLines: 100 }));

    expect(payload.pageContent).toBe(pageContent);
    expect(payload.totalLines).toBe(500);
    expect(payload.shownLines).toBe(100);
    expect(payload.offset).toBe(400);
    expect(payload.truncated).toBe(false);
    expect(payload.nextOffset).toBeNull();
    expect(payload.refMapCount).toBe(1);
  });

  it('carries helper truncation and nextOffset into the pagination hint', async () => {
    const pageContent = Array.from({ length: 300 }, (_, i) => `- item ${1 + i}`).join('\n');
    treeResponse = {
      success: true,
      windowed: true,
      pageContent,
      totalLines: 800,
      shownLines: 300,
      offset: 0,
      truncated: true,
      nextOffset: 300,
      refMap: [],
      viewport: { width: 800, height: 600, dpr: 1 },
      stats: { processed: 800, included: 800, durationMs: 9 },
    };

    const payload = parse(await readPageTool.execute({}));

    expect(payload.truncated).toBe(true);
    expect(payload.nextOffset).toBe(300);
    expect(payload.totalLines).toBe(800);
    expect(payload.hint).toContain('offset=300');
    expect(payload.pageContent.split('\n')).toHaveLength(300);
  });

  it('does not fall back to interactive elements for an offset past the end', async () => {
    treeResponse = {
      success: true,
      windowed: true,
      pageContent: '',
      totalLines: 500,
      shownLines: 0,
      offset: 500,
      truncated: false,
      nextOffset: null,
      refMap: [],
      viewport: { width: 800, height: 600, dpr: 1 },
      stats: { processed: 500, included: 500, durationMs: 2 },
    };

    const payload = parse(await readPageTool.execute({ offset: 500 }));

    expect(payload.success).toBe(true);
    expect(payload.pageContent).toBe('');
    expect(payload.shownLines).toBe(0);
    expect(payload.offset).toBe(500);
    expect(payload.fallbackUsed).toBeUndefined();
    const actions = sentMessages.map((m) => m?.action);
    expect(actions).not.toContain('getInteractiveElements');
  });

  it('preserves refs and the refMap for returned lines', async () => {
    const pageContent =
      '- button "Save" [ref=ref_7] (x=10,y=20)\n- link "Home" [ref=ref_8] (x=5,y=6)';
    treeResponse = {
      success: true,
      windowed: true,
      pageContent,
      totalLines: 2,
      shownLines: 2,
      offset: 0,
      truncated: false,
      nextOffset: null,
      refMap: [
        { ref: 'ref_7', selector: '#save', rect: { x: 0, y: 0, width: 1, height: 1 } },
        { ref: 'ref_8', selector: 'a.home', rect: { x: 0, y: 0, width: 1, height: 1 } },
      ],
      viewport: { width: 800, height: 600, dpr: 1 },
      stats: { processed: 2, included: 2, durationMs: 1 },
    };

    const payload = parse(await readPageTool.execute({}));

    expect(payload.pageContent).toBe(pageContent);
    expect(payload.pageContent).toContain('ref=ref_7');
    expect(payload.pageContent).toContain('ref=ref_8');
    expect(payload.refMapCount).toBe(2);
  });

  it('falls back to local windowing for older helpers without window metadata', async () => {
    const payload = parse(await readPageTool.execute({ offset: 100, maxLines: 50 }));

    expect(payload.totalLines).toBe(500);
    expect(payload.shownLines).toBe(50);
    expect(payload.offset).toBe(100);
    expect(payload.pageContent.startsWith('- item 101')).toBe(true);
  });
});

describe('chrome_read_page caps and frame routing', () => {
  it('reports helper node-limit stop metadata with truncated:true and an honest hint', async () => {
    const pageContent = Array.from({ length: 4000 }, (_, i) => `- item ${i + 1}`).join('\n');
    treeResponse = {
      success: true,
      windowed: true,
      pageContent,
      totalLines: 4000,
      shownLines: 4000,
      offset: 0,
      truncated: true,
      nextOffset: null,
      stopped: true,
      stopReason: 'node_limit',
      limits: { maxNodes: 4000, maxVisitedNodes: 20000, maxAttrValue: 160 },
      refMap: [],
      viewport: { width: 800, height: 600, dpr: 1 },
      stats: {
        processed: 4000,
        included: 4000,
        visited: 6000,
        excluded: 2000,
        stopped: true,
        durationMs: 10,
      },
    };

    const payload = parse(await readPageTool.execute({ full: true }));

    expect(payload.truncated).toBe(true);
    expect(payload.stopped).toBe(true);
    expect(payload.stopReason).toBe('node_limit');
    expect(payload.limits.maxNodes).toBe(4000);
    expect(payload.stats.visited).toBe(6000);
    expect(payload.hint).toContain('included-node limit (4000)');
    expect(payload.hint).toContain('incomplete');
    expect(payload.hint).not.toContain('return all lines');
  });

  it('reports visited work-budget stops', async () => {
    treeResponse = {
      success: true,
      windowed: true,
      pageContent: '- button "Go" [ref=ref_1] (x=1,y=2)',
      totalLines: 1,
      shownLines: 1,
      offset: 0,
      truncated: true,
      nextOffset: null,
      stopped: true,
      stopReason: 'visited_limit',
      limits: { maxNodes: 4000, maxVisitedNodes: 20000 },
      refMap: [],
      viewport: { width: 800, height: 600, dpr: 1 },
      stats: {
        processed: 1,
        included: 1,
        visited: 20000,
        excluded: 19999,
        stopped: true,
        durationMs: 5,
      },
    };

    const payload = parse(await readPageTool.execute({}));

    expect(payload.truncated).toBe(true);
    expect(payload.stopped).toBe(true);
    expect(payload.stopReason).toBe('visited_limit');
    expect(payload.hint).toContain('visited-node work budget (20000)');
  });

  it('caps the serialized response bytes and exposes byte-truncation metadata', async () => {
    const huge = (i: number) =>
      `- link "Item ${i}" [ref=ref_${i + 1}] (x=1,y=2) id="${'a'.repeat(150)}"`;
    treeResponse = makeTree(100, {
      pageContent: Array.from({ length: 100 }, (_, i) => huge(i)).join('\n'),
      windowed: true,
      shownLines: 100,
      totalLines: 100,
      offset: 0,
      truncated: false,
      nextOffset: null,
    });
    // Make the mocked response large enough to exceed the 256 KiB cap while
    // still being valid window metadata (shown/total consistent).
    treeResponse.pageContent = Array.from({ length: 4000 }, (_, i) => huge(i)).join('\n');
    treeResponse.totalLines = 4000;
    treeResponse.shownLines = 4000;

    const result = await readPageTool.execute({ full: true });
    const text = (result.content[0] as any).text as string;
    expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(256 * 1024);

    const payload = JSON.parse(text);
    expect(payload.success).toBe(true);
    expect(payload.truncated).toBe(true);
    expect(payload.bytesTruncated).toBe(true);
    expect(payload.shownLines).toBeLessThan(4000);
    expect(payload.nextOffset).toBe(payload.offset + payload.shownLines);
    expect(payload.hint).toContain('Response capped at');
    expect(payload.pageContent.split('\n')).toHaveLength(payload.shownLines);
  });

  it('routes a requested frameId to the content script and injected helper', async () => {
    // Make the ping miss so injectContentScript runs executeScript and we can
    // verify it targets only the requested frame.
    chromeMock.tabs.sendMessage.mockImplementation(
      async (_tabId: number, message: any, options?: any) => {
        if (message?.action?.endsWith('_ping')) throw new Error('no receiver');
        sentMessages.push(message);
        messageOptions.push(options);
        if (message?.action === 'generateAccessibilityTree') return treeResponse;
        return { success: false, error: 'unexpected action' };
      },
    );

    const payload = parse(await readPageTool.execute({ frameId: 7 }));
    expect(payload.frameId).toBe(7);

    const treeIndex = sentMessages.findIndex((m) => m?.action === 'generateAccessibilityTree');
    expect(messageOptions[treeIndex]).toMatchObject({ frameId: 7 });
    expect(chromeMock.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId: 10, frameIds: [7] } }),
    );
  });

  it('rejects an invalid frameId', async () => {
    const result = await readPageTool.execute({ frameId: -1 });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toMatch(/frameId/);
  });
});
