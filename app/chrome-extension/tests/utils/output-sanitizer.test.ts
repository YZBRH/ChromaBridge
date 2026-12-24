import { describe, expect, it } from 'vitest';

import { sanitizeAndLimitOutput } from '@/utils/output-sanitizer';

describe('sanitizeAndLimitOutput', () => {
  it('preserves repeated references that are not cycles', () => {
    const shared = { id: 7 };
    const result = sanitizeAndLimitOutput({ first: shared, second: shared });

    expect(result.truncated).toBe(false);
    expect(JSON.parse(result.text)).toEqual({ first: { id: 7 }, second: { id: 7 } });
  });

  it('still marks actual cycles', () => {
    const node: Record<string, unknown> = { name: 'root' };
    node.self = node;

    const result = sanitizeAndLimitOutput(node);

    expect(JSON.parse(result.text)).toEqual({ name: 'root', self: '[Circular]' });
  });

  it('keeps __proto__ keys as data without touching prototypes', () => {
    const value = JSON.parse('{"__proto__":{"polluted":true},"ok":1}');
    const result = sanitizeAndLimitOutput(value);
    const parsed = JSON.parse(result.text);

    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(true);
    expect(parsed['__proto__']).toEqual({ polluted: true });
    expect(parsed.ok).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('enforces depth, array, object and string limits', () => {
    const result = sanitizeAndLimitOutput(
      { nested: { deep: { value: 1 } }, list: [1, 2, 3], text: 'abcdefgh' },
      { maxDepth: 2, maxArrayLength: 2, maxObjectKeys: 10, maxStringLength: 4 },
    );
    const parsed = JSON.parse(result.text);

    expect(parsed.nested).toEqual({ deep: { value: '[MaxDepth]' } });
    expect(parsed.list).toEqual([1, 2, '[...truncated]']);
    expect(parsed.text).toBe('abcd... [truncated 4 chars]');
  });

  it('caps the serialized output in bytes', () => {
    const result = sanitizeAndLimitOutput('a'.repeat(500), { maxBytes: 120 });

    expect(result.truncated).toBe(true);
    expect(result.originalBytes).toBe(500);
    expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(120);
  });

  it('bounds high fan-out shared graphs before serialization', () => {
    let reads = 0;
    const leaf = {
      get id() {
        if (++reads > 1024) throw new Error('unbounded traversal');
        return 7;
      },
    };
    const row = Array(100).fill(leaf);
    const graph = Array(100).fill(row);
    const result = sanitizeAndLimitOutput(graph, { maxBytes: 512 });
    expect(result.truncated).toBe(true);
    expect(result.text.startsWith('[[{"id":7},{"id":7}')).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(512);
  });
});
