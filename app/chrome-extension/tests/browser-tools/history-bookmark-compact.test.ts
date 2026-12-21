// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { historyTool } from '../../entrypoints/background/tools/browser/history';
import {
  bookmarkDeleteTool,
  bookmarkSearchTool,
} from '../../entrypoints/background/tools/browser/bookmark';

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  (globalThis as any).chrome = {
    tabs: {
      query: vi.fn(async () => []),
      get: vi.fn(),
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
      onCreated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    debugger: {
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
      onDetach: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  };
});

describe('chrome_history compaction', () => {
  it('returns compact JSON, clamps maxResults and reports totals', async () => {
    const items = Array.from({ length: 5 }, (_, i) => ({
      id: String(i),
      url: `https://example.com/${i}`,
      title: `Page ${i}`,
      lastVisitTime: 1700000000000 + i,
      visitCount: 1,
      typedCount: 0,
    }));
    (globalThis as any).chrome.history = { search: vi.fn(async () => items) };

    const res = await historyTool.execute({ maxResults: 2, text: 'page' });
    const text = (res.content[0] as any).text;

    expect(text).not.toContain('\n  ');
    const payload = body(res);
    expect(payload.items).toHaveLength(2);
    expect(payload.returned).toBe(2);
    expect(payload.totalMatched).toBe(5);
    expect(payload.truncated).toBe(true);
    expect(payload.query).toBe('page');
    // Time range keeps epoch + ISO only, no duplicate formatted strings.
    expect(Object.keys(payload.timeRange).sort()).toEqual([
      'endTime',
      'endTimeISO',
      'startTime',
      'startTimeISO',
    ]);
    expect(payload.timeRange.startTimeISO).toBe(
      new Date(payload.timeRange.startTime).toISOString(),
    );
  });

  it('clamps oversized maxResults without breaking the query', async () => {
    (globalThis as any).chrome.history = {
      search: vi.fn(async () => {
        throw new Error('stop after inspecting args');
      }),
    };

    const res = await historyTool.execute({ maxResults: 999999 });
    expect(res.isError).toBe(true);
    expect((globalThis as any).chrome.history.search).toHaveBeenCalledWith(
      expect.objectContaining({ maxResults: 1000 }),
    );
  });
});

describe('chrome_bookmark_search/delete compaction', () => {
  const bookmarkNodes: Record<string, any> = {
    '1': { id: '1', title: 'Bookmarks bar', parentId: '0' },
    '0': { id: '0', title: '' },
    b1: { id: 'b1', title: 'Alpha', url: 'https://a.example/', parentId: '1' },
    b2: { id: 'b2', title: 'Beta', url: 'https://b.example/', parentId: '1' },
    b3: { id: 'b3', title: 'Gamma', url: 'https://c.example/', parentId: '1' },
  };

  function installBookmarks() {
    (globalThis as any).chrome.bookmarks = {
      search: vi.fn(async (query: any) => {
        if (query?.url) {
          return Object.values(bookmarkNodes).filter((n) => n.url === query.url);
        }
        return [bookmarkNodes.b1, bookmarkNodes.b2, bookmarkNodes.b3];
      }),
      get: vi.fn(async (id: string) => (bookmarkNodes[id] ? [bookmarkNodes[id]] : [])),
      getChildren: vi.fn(async () => []),
      getTree: vi.fn(async () => []),
      getSubTree: vi.fn(async () => []),
      remove: vi.fn(async () => undefined),
      create: vi.fn(async () => ({ id: 'new' })),
    };
  }

  beforeEach(installBookmarks);

  it('search uses compact JSON, clamps results and reports totals', async () => {
    const res = await bookmarkSearchTool.execute({ query: 'a', maxResults: 2 });
    const text = (res.content[0] as any).text;

    expect(text).not.toContain('\n  ');
    const payload = body(res);
    expect(payload.bookmarks).toHaveLength(2);
    expect(payload.totalMatched).toBe(3);
    expect(payload.returned).toBe(2);
    expect(payload.truncated).toBe(true);
    expect(payload.totalResults).toBe(2);
    expect(payload.bookmarks[0].folderPath).toBe('Bookmarks bar');
  });

  it('search clamps maxResults above the hard cap', async () => {
    const res = await bookmarkSearchTool.execute({ query: 'a', maxResults: 99999 });
    const payload = body(res);

    expect(payload.bookmarks).toHaveLength(3);
    expect(payload.truncated).toBe(false);
  });

  it('delete returns compact output with totalMatched', async () => {
    const res = await bookmarkDeleteTool.execute({
      url: 'https://a.example/',
      all: true,
    });
    const text = (res.content[0] as any).text;

    expect(text).not.toContain('\n  ');
    const payload = body(res);
    expect(payload.totalMatched).toBe(1);
    expect(payload.deletedCount).toBe(1);
    expect(payload.deletedBookmarks[0].folderPath).toBe('Bookmarks bar');
    expect((globalThis as any).chrome.bookmarks.remove).toHaveBeenCalledWith('b1');
  });
});
