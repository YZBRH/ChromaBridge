// engine/logging/failure-screenshot.ts — failure screenshot result shaping
import type { RunLogEntry } from '../../types';

export interface FailureScreenshotResult {
  onFailure?: string | null;
  onFailureAvailable?: boolean;
  onFailureBytes?: number;
}

export function base64DecodedByteLength(value: string): number {
  if (!value) return 0;
  const clean = value.replace(/[\r\n\t ]+/g, '');
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Build the screenshots block for a run result.
 *
 * By default the failure screenshot base64 is NOT inlined: only availability
 * and its decoded byte size are returned. Callers that need the image must set
 * includeFailureScreenshot=true.
 */
export function summarizeFailureScreenshot(
  logs: RunLogEntry[] | undefined,
  includeFailureScreenshot: boolean,
): FailureScreenshotResult {
  const failed = logs?.find(
    (entry) => entry.status === 'failed' && typeof entry.screenshotBase64 === 'string',
  );
  const base64 = failed?.screenshotBase64;
  if (!base64) return { onFailure: null };
  const payload: FailureScreenshotResult = {
    onFailureAvailable: true,
    onFailureBytes: base64DecodedByteLength(base64),
  };
  return includeFailureScreenshot ? { ...payload, onFailure: base64 } : payload;
}

/**
 * Remove inline screenshots from returned logs. The image (when requested) is
 * delivered once via `screenshots.onFailure`, so keeping the same base64 in the
 * log entries would duplicate a multi-MB payload.
 */
export function stripFailureScreenshots(
  logs: RunLogEntry[] | undefined,
): RunLogEntry[] | undefined {
  if (!logs) return logs;
  return logs.map((entry) => {
    if (entry.screenshotBase64 === undefined) return entry;
    const { screenshotBase64: _ignored, ...rest } = entry;
    return rest;
  });
}
