import { describe, expect, it } from 'vitest';

import {
  extractToolError,
  hasTargetSpec,
  stripCompositeSelector,
  toSelectorTarget,
} from '@/entrypoints/background/record-replay/actions/handlers/common';

describe('record-replay action handler common helpers', () => {
  it('detects valid selector target specs', () => {
    expect(hasTargetSpec({ ref: 'e12' })).toBe(true);
    expect(hasTargetSpec({ ref: '   ' })).toBe(false);
    expect(hasTargetSpec({ candidates: [{ type: 'css', selector: '#a' }] })).toBe(true);
    expect(hasTargetSpec({ candidates: [] })).toBe(false);
    expect(hasTargetSpec(null)).toBe(false);
    expect(hasTargetSpec('ref')).toBe(false);
  });

  it('strips composite frame selectors without altering plain ones', () => {
    expect(stripCompositeSelector(' #main ')).toBe('#main');
    expect(stripCompositeSelector('frame-a|> frame-b|>#submit')).toBe('#submit');
    expect(stripCompositeSelector('frame-a|>')).toBe('frame-a');
    expect(stripCompositeSelector('')).toBe('');
  });

  it('extracts the first textual error from a tool result', () => {
    expect(extractToolError({ content: [{ text: 'boom' }] }, 'fallback')).toBe('boom');
    expect(extractToolError({ content: [{ type: 'image' }, { text: 'later' }] }, 'fallback')).toBe(
      'later',
    );
    expect(extractToolError({ content: [] }, 'fallback')).toBe('fallback');
    expect(extractToolError(null, 'fallback')).toBe('fallback');
  });

  it('keeps css and attr candidate types when converting a target', () => {
    const converted = toSelectorTarget(
      {
        candidates: [
          { type: 'css', selector: '#first' },
          { type: 'attr', selector: '[data-id="2"]' },
        ],
      } as never,
      {} as never,
    );

    expect(converted.firstCandidateType).toBe('css');
    expect(converted.firstCssOrAttr).toBe('#first');
    expect(
      converted.selectorTarget.candidates.map((candidate) => ({
        type: candidate.type,
        value: candidate.value,
      })),
    ).toEqual([
      { type: 'css', value: '#first' },
      { type: 'attr', value: '[data-id="2"]' },
    ]);
  });
});
