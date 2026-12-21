/**
 * Lightweight timing instrumentation for chrome_screenshot.
 *
 * Disabled by default: nothing is logged and no timing data is attached to the
 * tool result. Enable per call with `debugTimings: true`, or globally with the
 * `CHROME_MCP_SCREENSHOT_TIMINGS=1` environment variable (tests) or
 * `globalThis.__CHROME_MCP_SCREENSHOT_TIMINGS__ = true` (benchmark harnesses).
 */

export interface ScreenshotTimingEntry {
  label: string;
  /** Milliseconds spent inside this segment. */
  ms: number;
  /** Milliseconds since the recorder started when the segment finished. */
  atMs: number;
}

export interface ScreenshotTimings {
  enabled: boolean;
  totalMs: number;
  entries: ScreenshotTimingEntry[];
}

export type ScreenshotTimingMeta = Record<string, unknown>;

function now(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

function envDebugEnabled(): boolean {
  try {
    const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
    const raw = proc?.env?.CHROME_MCP_SCREENSHOT_TIMINGS;
    return raw === '1' || String(raw).toLowerCase() === 'true';
  } catch {
    return false;
  }
}

/** Whether timing collection is enabled for this call. */
export function isScreenshotTimingEnabled(explicit?: boolean): boolean {
  if (explicit === true) return true;
  if (
    (globalThis as { __CHROME_MCP_SCREENSHOT_TIMINGS__?: boolean })
      .__CHROME_MCP_SCREENSHOT_TIMINGS__ === true
  ) {
    return true;
  }
  return envDebugEnabled();
}

export interface ScreenshotTimingRecorder {
  readonly enabled: boolean;
  /** Record a completed segment. */
  mark(label: string, ms: number, meta?: ScreenshotTimingMeta): void;
  /** Measure an async or sync function and record its label. */
  measure<T>(label: string, fn: () => T | Promise<T>, meta?: ScreenshotTimingMeta): Promise<T>;
  /** Milliseconds since the recorder started. */
  elapsed(): number;
  /** Serializable snapshot; only entries when enabled. */
  snapshot(): ScreenshotTimings;
}

export function createScreenshotTimings(enabled: boolean): ScreenshotTimingRecorder {
  const startedAt = now();
  const entries: ScreenshotTimingEntry[] = [];

  const record = (label: string, ms: number) => {
    if (!enabled) return;
    entries.push({
      label,
      ms: Math.round(ms * 100) / 100,
      atMs: Math.round((now() - startedAt) * 100) / 100,
    });
  };

  return {
    enabled,
    mark(label, ms) {
      record(label, ms);
    },
    async measure<T>(label: string, fn: () => T | Promise<T>): Promise<T> {
      if (!enabled) return await fn();
      const start = now();
      try {
        return await fn();
      } finally {
        record(label, now() - start);
      }
    },
    elapsed() {
      return now() - startedAt;
    },
    snapshot() {
      return {
        enabled,
        totalMs: Math.round((now() - startedAt) * 100) / 100,
        entries: entries.map((entry) => ({ ...entry })),
      };
    },
  };
}

/** Render a compact one-line timing summary for debug logging. */
export function formatScreenshotTimings(timings: ScreenshotTimings): string {
  const parts = timings.entries.map((entry) => `${entry.label}=${entry.ms}ms`);
  return `total=${timings.totalMs}ms ${parts.join(' ')}`.trim();
}
