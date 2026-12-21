import { describe, expect, it } from 'vitest';
import {
  isFreshTechSnapshot,
  mergeToolkitSlots,
  normalizeOrderList,
  sameOrder,
  shouldApplySidepanelRequest,
} from '@/common/toolkit/ui-sync';

const DEFAULTS = [
  'edit',
  'marker',
  'script',
  'manage',
  'network',
  'tech',
  'proxy',
  'privacy',
] as const;
type Key = (typeof DEFAULTS)[number];

describe('normalizeOrderList', () => {
  it('keeps known keys, drops duplicates and appends missing defaults', () => {
    expect(normalizeOrderList(['tech', 'bogus', 'network', 'tech'], DEFAULTS)).toEqual([
      'tech',
      'network',
      'edit',
      'marker',
      'script',
      'manage',
      'proxy',
      'privacy',
    ]);
  });

  it('is idempotent, so a storage echo does not trigger another write loop', () => {
    const once = normalizeOrderList(['privacy', 'tech'], DEFAULTS);
    const twice = normalizeOrderList(once, DEFAULTS);
    expect(sameOrder(once, twice)).toBe(true);
  });

  it('falls back to the full default order for invalid values', () => {
    expect(normalizeOrderList(undefined, DEFAULTS)).toEqual([...DEFAULTS]);
    expect(normalizeOrderList('nope', DEFAULTS)).toEqual([...DEFAULTS]);
  });
});

describe('sameOrder', () => {
  it('compares element order, not just membership', () => {
    expect(sameOrder(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameOrder(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameOrder(['a'], ['a', 'b'])).toBe(false);
  });
});

describe('mergeToolkitSlots', () => {
  const isToolkit = (key: Key): boolean =>
    key === 'network' || key === 'tech' || key === 'proxy' || key === 'privacy';

  it('replaces only toolkit slots and leaves quick tools in place', () => {
    const order: Key[] = [
      'edit',
      'network',
      'marker',
      'tech',
      'script',
      'proxy',
      'manage',
      'privacy',
    ];
    const merged = mergeToolkitSlots(order, isToolkit, ['privacy', 'proxy', 'tech', 'network']);
    expect(merged).toEqual([
      'edit',
      'privacy',
      'marker',
      'proxy',
      'script',
      'tech',
      'manage',
      'network',
    ]);
  });

  it('is idempotent, so applying the same shared order twice does not write again', () => {
    const order: Key[] = [
      'edit',
      'network',
      'marker',
      'tech',
      'script',
      'proxy',
      'manage',
      'privacy',
    ];
    const once = mergeToolkitSlots(order, isToolkit, ['tech', 'network', 'privacy', 'proxy']);
    const twice = mergeToolkitSlots(once, isToolkit, ['tech', 'network', 'privacy', 'proxy']);
    expect(sameOrder(once, twice)).toBe(true);
  });
});

describe('shouldApplySidepanelRequest', () => {
  it('applies a fresh request in the matching window', () => {
    expect(
      shouldApplySidepanelRequest({
        seq: 'req-2',
        consumedSeq: 'req-1',
        requestWindow: 42,
        currentWindow: 42,
      }),
    ).toBe(true);
  });

  it('treats requests as one-shot', () => {
    expect(
      shouldApplySidepanelRequest({
        seq: 'req-2',
        consumedSeq: 'req-2',
        requestWindow: 42,
        currentWindow: 42,
      }),
    ).toBe(false);
  });

  it('ignores requests aimed at another window', () => {
    expect(
      shouldApplySidepanelRequest({
        seq: 'req-2',
        consumedSeq: 'req-1',
        requestWindow: 7,
        currentWindow: 42,
      }),
    ).toBe(false);
  });

  it('allows legacy requests without a window id or with WINDOW_ID_CURRENT', () => {
    expect(shouldApplySidepanelRequest({ seq: 'req-2', currentWindow: 42 })).toBe(true);
    expect(
      shouldApplySidepanelRequest({
        seq: 'req-2',
        requestWindow: -2,
        currentWindow: 42,
      }),
    ).toBe(true);
  });

  it('rejects missing or invalid sequences', () => {
    expect(shouldApplySidepanelRequest({ currentWindow: 42 })).toBe(false);
    expect(shouldApplySidepanelRequest({ seq: '', currentWindow: 42 })).toBe(false);
  });
});

describe('isFreshTechSnapshot', () => {
  it('accepts snapshots produced after the rescan started', () => {
    expect(isFreshTechSnapshot(1_000, 1_000)).toBe(true);
    expect(isFreshTechSnapshot(1_500, 1_000)).toBe(true);
  });

  it('rejects pre-rescan snapshots so old data stops the poll immediately', () => {
    expect(isFreshTechSnapshot(999, 1_000)).toBe(false);
    expect(isFreshTechSnapshot(Number.NaN, 1_000)).toBe(false);
  });
});
