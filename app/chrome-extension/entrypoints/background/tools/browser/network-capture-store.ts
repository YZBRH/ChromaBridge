import type { ToolResult } from '@/common/tool-handler';

/**
 * Bounded store of completed network captures.
 *
 * Auto-stop (max capture time / inactivity timeout) previously discarded the
 * collected requests, so a later stop or export_har failed with "No active
 * captures". Both backends and the unified tool record their completed results
 * here; a subsequent stop/export_har can return the completed capture with its
 * completion reason.
 */
export type CaptureStopReason =
  'user_request' | 'max_capture_time' | 'inactivity_timeout' | 'auto_stop_timeout';

export type CaptureBackend = 'webRequest' | 'debugger';

export interface CompletedCaptureOptions {
  stoppedBy?: CaptureStopReason;
  autoStopped?: boolean;
  backend?: CaptureBackend;
}

export interface CompletedCaptureRecord {
  tabId: number;
  tabUrl?: string;
  tabTitle?: string;
  captureStartTime?: number;
  captureEndTime?: number;
  requests: any[];
  commonRequestHeaders?: Record<string, string>;
  commonResponseHeaders?: Record<string, string>;
  stoppedBy: CaptureStopReason;
  autoStopped: boolean;
  backend?: CaptureBackend;
  /** Full stop result payload (includes backend-specific fields). */
  result?: Record<string, any>;
  storedAt: number;
}

/** Bound the number of retained captures; oldest entries are evicted first. */
export const MAX_STORED_CAPTURES = 10;

const completedCaptures = new Map<number, CompletedCaptureRecord>();

function normalizeStopReason(value: unknown): CaptureStopReason {
  if (
    value === 'user_request' ||
    value === 'max_capture_time' ||
    value === 'inactivity_timeout' ||
    value === 'auto_stop_timeout'
  ) {
    return value;
  }
  return 'user_request';
}

/**
 * Record a completed capture for a tab. Accepts either a backend `resultData`
 * object or a stop-tool JSON payload; both expose the same core fields.
 */
export function rememberCompletedCapture(
  tabId: number,
  data: Record<string, any> | null | undefined,
  options: CompletedCaptureOptions = {},
): CompletedCaptureRecord | null {
  if (!Number.isFinite(tabId) || !data || typeof data !== 'object') return null;
  const requests = Array.isArray(data.requests) ? data.requests : [];
  const stoppedBy = normalizeStopReason(options.stoppedBy ?? data.stoppedBy);
  const autoStopped =
    options.autoStopped !== undefined
      ? options.autoStopped
      : data.autoStopped === true || stoppedBy !== 'user_request';
  const capture: CompletedCaptureRecord = {
    tabId,
    tabUrl: typeof data.tabUrl === 'string' ? data.tabUrl : undefined,
    tabTitle: typeof data.tabTitle === 'string' ? data.tabTitle : undefined,
    captureStartTime: typeof data.captureStartTime === 'number' ? data.captureStartTime : undefined,
    captureEndTime: typeof data.captureEndTime === 'number' ? data.captureEndTime : undefined,
    requests,
    commonRequestHeaders: data.commonRequestHeaders,
    commonResponseHeaders: data.commonResponseHeaders,
    stoppedBy,
    autoStopped,
    backend:
      options.backend ??
      (data.backend === 'debugger'
        ? 'debugger'
        : data.backend === 'webRequest'
          ? 'webRequest'
          : undefined),
    result: { ...data, stoppedBy, autoStopped },
    storedAt: Date.now(),
  };
  completedCaptures.delete(tabId);
  completedCaptures.set(tabId, capture);
  while (completedCaptures.size > MAX_STORED_CAPTURES) {
    const oldest = completedCaptures.keys().next().value as number | undefined;
    if (oldest === undefined) break;
    completedCaptures.delete(oldest);
  }
  return capture;
}

/** Return the stored capture for a tab, or the most recently stored capture. */
export function getCompletedCapture(tabId?: number): CompletedCaptureRecord | undefined {
  if (typeof tabId === 'number' && Number.isFinite(tabId)) {
    return completedCaptures.get(tabId);
  }
  let latest: CompletedCaptureRecord | undefined;
  for (const capture of completedCaptures.values()) {
    if (!latest || capture.storedAt >= latest.storedAt) latest = capture;
  }
  return latest;
}

export function getLatestAutoStoppedCapture(tabId?: number): CompletedCaptureRecord | undefined {
  if (typeof tabId === 'number' && Number.isFinite(tabId)) {
    const capture = completedCaptures.get(tabId);
    return capture?.autoStopped ? capture : undefined;
  }
  let latest: CompletedCaptureRecord | undefined;
  for (const capture of completedCaptures.values()) {
    if (!capture.autoStopped) continue;
    if (!latest || capture.storedAt >= latest.storedAt) latest = capture;
  }
  return latest;
}

export function clearCompletedCaptures(): void {
  completedCaptures.clear();
}

/**
 * Build the stop-tool result for an already-completed capture so a subsequent
 * stop returns the data (and completion reason) instead of an error.
 */
export function buildCompletedCaptureToolResult(capture: CompletedCaptureRecord): ToolResult {
  const resultData = capture.result || {};
  const payload = {
    ...resultData,
    success: true,
    message:
      `Capture for tab ${capture.tabId} was already stopped (${capture.stoppedBy}). ` +
      `${capture.requests.length} requests captured.`,
    tabId: capture.tabId,
    tabUrl: resultData.tabUrl ?? capture.tabUrl ?? 'N/A',
    tabTitle: resultData.tabTitle ?? capture.tabTitle ?? 'Unknown Tab',
    requestCount: resultData.requestCount ?? capture.requests.length,
    requests: capture.requests,
    commonRequestHeaders: resultData.commonRequestHeaders ?? capture.commonRequestHeaders ?? {},
    commonResponseHeaders: resultData.commonResponseHeaders ?? capture.commonResponseHeaders ?? {},
    captureStartTime: resultData.captureStartTime ?? capture.captureStartTime,
    captureEndTime: resultData.captureEndTime ?? capture.captureEndTime,
    stoppedBy: capture.stoppedBy,
    autoStopped: capture.autoStopped,
    completed: true,
    alreadyStopped: true,
    remainingCaptures: [],
    note:
      'No capture is currently active; returned the last completed capture ' +
      `(stopped by ${capture.stoppedBy}).`,
  };
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    isError: false,
  };
}
