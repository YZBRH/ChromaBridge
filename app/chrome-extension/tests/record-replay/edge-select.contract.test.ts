import { describe, expect, it } from 'vitest';
import { selectNextEdge } from '@/entrypoints/background/record-replay/edge-select';

const edges: Array<{ id: string; label?: string }> = [
  { id: 'e1', label: 'default' },
  { id: 'e2', label: 'true' },
  { id: 'e3' },
];

describe('V2 strict edge selection', () => {
  it('selects a requested non-default label', () => {
    expect(selectNextEdge(edges, 'true')?.id).toBe('e2');
  });

  it('never falls back to the default edge for a missing non-default label', () => {
    expect(selectNextEdge(edges, 'false')).toBeUndefined();
  });

  it('treats a missing label as default', () => {
    expect(selectNextEdge([{ id: 'only', label: undefined }], undefined)?.id).toBe('only');
    expect(selectNextEdge(edges, 'default')?.id).toBe('e1');
  });

  it('does not use a single non-default edge as a fallback', () => {
    expect(selectNextEdge([{ id: 'e2', label: 'true' }], 'false')).toBeUndefined();
  });
});
