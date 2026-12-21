import { describe, expect, it } from 'vitest';
import { safeTopLevelMime } from '@/entrypoints/response-viewer/safe-mime';

describe('safeTopLevelMime', () => {
  it('never lets a text response render as HTML/SVG at the extension origin', () => {
    expect(safeTopLevelMime(false)).toBe('text/plain;charset=utf-8');
  });

  it('serves binary responses as an opaque download', () => {
    expect(safeTopLevelMime(true)).toBe('application/octet-stream');
  });
});
