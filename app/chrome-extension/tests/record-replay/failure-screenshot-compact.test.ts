// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  base64DecodedByteLength,
  stripFailureScreenshots,
  summarizeFailureScreenshot,
} from '../../entrypoints/background/record-replay/engine/logging/failure-screenshot';
import type { RunLogEntry } from '../../entrypoints/background/record-replay/types';

const base64 = Buffer.from('fake-screenshot-bytes').toString('base64');

function logs(): RunLogEntry[] {
  return [
    { stepId: 's1', status: 'success', message: 'ok' },
    { stepId: 's2', status: 'failed', message: 'boom', screenshotBase64: base64 },
  ];
}

describe('failure screenshot result shaping', () => {
  it('reports availability and byte size without inlining base64 by default', () => {
    const result = summarizeFailureScreenshot(logs(), false);

    expect(result).toEqual({
      onFailureAvailable: true,
      onFailureBytes: 21,
    });
    expect(result).not.toHaveProperty('onFailure');
    expect(base64DecodedByteLength(base64)).toBe(21);
  });

  it('inlines base64 only when explicitly requested', () => {
    const result = summarizeFailureScreenshot(logs(), true);

    expect(result.onFailureAvailable).toBe(true);
    expect(result.onFailureBytes).toBe(21);
    expect(result.onFailure).toBe(base64);
  });

  it('returns a null marker when there is no failed screenshot', () => {
    const result = summarizeFailureScreenshot(
      [{ stepId: 's1', status: 'failed', message: 'no image' }],
      false,
    );
    expect(result).toEqual({ onFailure: null });
  });

  it('strips screenshots from returned logs to avoid duplication', () => {
    const stripped = stripFailureScreenshots(logs());

    expect(stripped).toHaveLength(2);
    expect(stripped?.[1]).not.toHaveProperty('screenshotBase64');
    expect(stripped?.[1]).toMatchObject({ stepId: 's2', status: 'failed' });
  });
});
