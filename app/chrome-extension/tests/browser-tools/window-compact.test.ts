// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { windowTool } from '../../entrypoints/background/tools/browser/window';

function body(result: any): any {
  return JSON.parse(result.content[0].text);
}

const longUrl = 'https://example.com/' + 'u'.repeat(3000);
const longTitle = 'T'.repeat(400);

beforeEach(() => {
  (globalThis as any).chrome = {
    windows: {
      getAll: vi.fn(async () => [
        {
          id: 1,
          tabs: [
            { id: 11, url: longUrl, title: longTitle, active: true },
            { id: 12, url: 'https://b.example/', title: 'B', active: false },
          ],
        },
        {
          id: 2,
          tabs: [{ id: 21, url: 'https://c.example/', title: 'C', active: true }],
        },
      ]),
    },
  };
});

describe('get_windows_and_tabs compaction', () => {
  it('caps URL/title lengths and flags truncation', async () => {
    const res = await windowTool.execute({});
    const payload = body(res);

    const first = payload.windows[0].tabs[0];
    expect(first.url).toHaveLength(2048);
    expect(first.urlTruncated).toBe(true);
    expect(first.title).toHaveLength(300);
    expect(first.titleTruncated).toBe(true);

    const second = payload.windows[0].tabs[1];
    expect(second.urlTruncated).toBeUndefined();
    expect(second.titleTruncated).toBeUndefined();

    expect(payload.tabCount).toBe(3);
    expect(payload.returnedTabCount).toBe(3);
    expect(payload.truncated).toBe(false);
  });

  it('applies a cross-window tab limit', async () => {
    const res = await windowTool.execute({ limit: 2 });
    const payload = body(res);

    expect(payload.tabCount).toBe(3);
    expect(payload.returnedTabCount).toBe(2);
    expect(payload.truncated).toBe(true);
    expect(payload.windows[0].tabs).toHaveLength(2);
    expect(payload.windows[1].tabs).toHaveLength(0);
  });

  it('includeTitles=false omits titles', async () => {
    const res = await windowTool.execute({ includeTitles: false });
    const payload = body(res);

    expect(payload.windows[0].tabs[0]).not.toHaveProperty('title');
    expect(payload.windows[0].tabs[0]).not.toHaveProperty('titleTruncated');
  });

  it('full=true keeps full URLs and titles', async () => {
    const res = await windowTool.execute({ full: true });
    const payload = body(res);

    expect(payload.windows[0].tabs[0].url).toBe(longUrl);
    expect(payload.windows[0].tabs[0].title).toBe(longTitle);
    expect(payload.windows[0].tabs[0].urlTruncated).toBeUndefined();
    expect(payload.windows[0].tabs[0].titleTruncated).toBeUndefined();
  });
});
