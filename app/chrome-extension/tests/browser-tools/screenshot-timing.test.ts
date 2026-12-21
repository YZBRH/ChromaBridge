import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createScreenshotTimings,
  formatScreenshotTimings,
  isScreenshotTimingEnabled,
} from '../../utils/screenshot-timing';

afterEach(() => {
  delete process.env.CHROME_MCP_SCREENSHOT_TIMINGS;
  delete (globalThis as any).__CHROME_MCP_SCREENSHOT_TIMINGS__;
});

describe('screenshot timing instrumentation', () => {
  it('is disabled by default and records nothing', async () => {
    expect(isScreenshotTimingEnabled()).toBe(false);
    const timings = createScreenshotTimings(false);
    timings.mark('capture', 12);
    await timings.measure('resize', async () => undefined);
    const snapshot = timings.snapshot();
    expect(snapshot.enabled).toBe(false);
    expect(snapshot.entries).toEqual([]);
  });

  it('records segments when explicitly enabled', async () => {
    const timings = createScreenshotTimings(true);
    timings.mark('queueWait', 3);
    timings.mark('resolveTab', 1);
    await timings.measure('capture', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const snapshot = timings.snapshot();
    expect(snapshot.enabled).toBe(true);
    expect(snapshot.entries.map((entry) => entry.label)).toEqual([
      'queueWait',
      'resolveTab',
      'capture',
    ]);
    expect(snapshot.entries[2].ms).toBeGreaterThanOrEqual(4);
    expect(snapshot.totalMs).toBeGreaterThanOrEqual(snapshot.entries[2].ms);
    expect(formatScreenshotTimings(snapshot)).toContain('capture=');
  });

  it('enables via the environment or a global flag', () => {
    process.env.CHROME_MCP_SCREENSHOT_TIMINGS = '1';
    expect(isScreenshotTimingEnabled()).toBe(true);
    delete process.env.CHROME_MCP_SCREENSHOT_TIMINGS;
    (globalThis as any).__CHROME_MCP_SCREENSHOT_TIMINGS__ = true;
    expect(isScreenshotTimingEnabled()).toBe(true);
    expect(isScreenshotTimingEnabled(false)).toBe(true);
  });

  it('does not measure before throwing from a measured function', async () => {
    const timings = createScreenshotTimings(true);
    const spy = vi.fn();
    await expect(
      timings.measure('failing', async () => {
        spy();
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(spy).toHaveBeenCalledTimes(1);
    // The segment is still recorded so the failure point is visible.
    expect(timings.snapshot().entries.map((entry) => entry.label)).toEqual(['failing']);
  });
});
