// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { scaleCoordinates, type ScreenshotContext } from '../../utils/screenshot-context';

function ctx(overrides: Partial<ScreenshotContext> = {}): ScreenshotContext {
  return {
    screenshotWidth: 1600,
    screenshotHeight: 1200,
    viewportWidth: 800,
    viewportHeight: 600,
    devicePixelRatio: 2,
    timestamp: Date.now(),
    ...overrides,
  };
}

describe('scaleCoordinates', () => {
  it('maps device-pixel screenshots back to CSS viewport pixels (DPR included)', () => {
    expect(scaleCoordinates(1600, 1200, ctx())).toEqual({ x: 800, y: 600 });
    expect(scaleCoordinates(800, 600, ctx())).toEqual({ x: 400, y: 300 });
    expect(scaleCoordinates(0, 0, ctx())).toEqual({ x: 0, y: 0 });
  });

  it('uses the compressed output dimensions when storeBase64 downscales', () => {
    // 1600x1200 capture compressed to 70% => 1120x840. Coordinates from the
    // returned image must still land on the full 800x600 CSS viewport.
    const compressed = ctx({ screenshotWidth: 1120, screenshotHeight: 840 });
    expect(scaleCoordinates(1120, 840, compressed)).toEqual({ x: 800, y: 600 });
    expect(scaleCoordinates(560, 420, compressed)).toEqual({ x: 400, y: 300 });
  });

  it('returns input unchanged when the context is incomplete', () => {
    expect(scaleCoordinates(12, 34, ctx({ screenshotWidth: 0 }))).toEqual({ x: 12, y: 34 });
  });
});
