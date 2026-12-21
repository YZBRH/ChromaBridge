import { TOOL_NAMES, TOOL_SCHEMAS } from './tools';

/**
 * Multi-instance batch orchestration (`chrome_batch`).
 *
 * The schema and the pure validation/aggregation engine live here so the
 * native bridge and the extension executor share one definition. The actual
 * dispatch is injected: the native bridge routes each child call through the
 * regular `instanceId` path, while the extension can only run locally.
 */

export const CHROME_BATCH_LIMITS = {
  minTargets: 1,
  maxTargets: 8,
  minConcurrency: 1,
  maxConcurrency: 4,
  defaultConcurrency: 2,
  defaultTimeoutMs: 30_000,
  maxTimeoutMs: 120_000,
} as const;

/** Tools that are never valid batch children. */
export const CHROME_BATCH_FORBIDDEN_TOOLS: ReadonlySet<string> = new Set<string>([
  TOOL_NAMES.BROWSER.BATCH,
  TOOL_NAMES.BROWSER.LIST_INSTANCES,
]);

/** Browser tools that can be dispatched per instance. */
export const CHROME_BATCHABLE_TOOLS: ReadonlySet<string> = new Set<string>(
  TOOL_SCHEMAS.map((tool) => tool.name).filter((name) => !CHROME_BATCH_FORBIDDEN_TOOLS.has(name)),
);

/** `chrome_background_browser` actions that must not run inside a batch. */
const BATCH_FORBIDDEN_BACKGROUND_ACTIONS: ReadonlySet<string> = new Set<string>(['start', 'stop']);

export type ChromeBatchStatus = 'ok' | 'error' | 'timeout';

export interface ChromeBatchRequest {
  targets: string[];
  tool: string;
  args: Record<string, unknown>;
  concurrency: number;
  timeoutMs: number;
  continueOnError: boolean;
}

export type ChromeBatchParseResult =
  { ok: true; request: ChromeBatchRequest } | { ok: false; error: string };

export interface ChromeBatchParseOptions {
  /** Extra admission check (profile / disabledTools) applied to the child tool. */
  isToolAllowed?: (tool: string) => boolean;
}

export interface ChromeBatchResultEntry {
  instanceId: string;
  status: ChromeBatchStatus;
  elapsedMs: number;
  result?: unknown;
  error?: string;
}

export interface ChromeBatchSummary {
  total: number;
  ok: number;
  error: number;
  timeout: number;
}

export interface ChromeBatchRunResult {
  summary: ChromeBatchSummary;
  results: ChromeBatchResultEntry[];
}

/** Outcome of one child call. `timeout` distinguishes the timeout status. */
export interface ChromeBatchCallOutcome {
  ok: boolean;
  result?: unknown;
  error?: string;
  timeout?: boolean;
}

export type ChromeBatchDispatch = (
  target: string,
  tool: string,
  args: Record<string, unknown>,
  timeoutMs: number,
) => Promise<ChromeBatchCallOutcome>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIntegerInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Validate `chrome_batch` arguments. Unknown extra keys are ignored so the
 * generic `instanceId` routing parameter (injected by `tools/list`) does not
 * break the call.
 */
export function parseChromeBatchArgs(
  raw: unknown,
  options: ChromeBatchParseOptions = {},
): ChromeBatchParseResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'arguments must be an object.' };
  }

  const rawTargets = raw.targets;
  if (!Array.isArray(rawTargets)) {
    return { ok: false, error: 'targets must be an array of instance IDs.' };
  }
  if (rawTargets.length < CHROME_BATCH_LIMITS.minTargets) {
    return { ok: false, error: 'targets must contain at least 1 instance ID.' };
  }
  if (rawTargets.length > CHROME_BATCH_LIMITS.maxTargets) {
    return {
      ok: false,
      error: `targets may contain at most ${CHROME_BATCH_LIMITS.maxTargets} instance IDs.`,
    };
  }
  const targets: string[] = [];
  for (const entry of rawTargets) {
    if (typeof entry !== 'string' || !entry.trim()) {
      return { ok: false, error: 'each target must be a non-empty instance ID.' };
    }
    targets.push(entry.trim());
  }

  const rawTool = raw.tool;
  if (typeof rawTool !== 'string' || !rawTool.trim()) {
    return { ok: false, error: 'tool must be a non-empty browser tool name.' };
  }
  const tool = rawTool.trim();
  if (tool === TOOL_NAMES.BROWSER.BATCH) {
    return { ok: false, error: 'chrome_batch cannot call itself (recursion is not allowed).' };
  }
  if (tool === TOOL_NAMES.BROWSER.LIST_INSTANCES) {
    return {
      ok: false,
      error: `${TOOL_NAMES.BROWSER.LIST_INSTANCES} is a bridge-level tool and cannot be batched.`,
    };
  }
  if (!CHROME_BATCHABLE_TOOLS.has(tool)) {
    return { ok: false, error: `"${tool}" is not an allowed browser tool for chrome_batch.` };
  }
  if (options.isToolAllowed && !options.isToolAllowed(tool)) {
    return { ok: false, error: `tool "${tool}" is not allowed by the active policy/profile.` };
  }

  let args: Record<string, unknown> = {};
  if (raw.args !== undefined) {
    if (!isPlainObject(raw.args)) {
      return { ok: false, error: 'args must be an object.' };
    }
    args = raw.args;
  }

  if (tool === TOOL_NAMES.BROWSER.BACKGROUND_BROWSER) {
    const action = typeof args.action === 'string' ? args.action : 'status';
    if (BATCH_FORBIDDEN_BACKGROUND_ACTIONS.has(action)) {
      return {
        ok: false,
        error: `${TOOL_NAMES.BROWSER.BACKGROUND_BROWSER} action "${action}" cannot run inside a batch; only status is allowed.`,
      };
    }
  }

  let concurrency: number = CHROME_BATCH_LIMITS.defaultConcurrency;
  if (raw.concurrency !== undefined) {
    if (
      typeof raw.concurrency !== 'number' ||
      !isIntegerInRange(
        raw.concurrency,
        CHROME_BATCH_LIMITS.minConcurrency,
        CHROME_BATCH_LIMITS.maxConcurrency,
      )
    ) {
      return {
        ok: false,
        error: `concurrency must be an integer between ${CHROME_BATCH_LIMITS.minConcurrency} and ${CHROME_BATCH_LIMITS.maxConcurrency}.`,
      };
    }
    concurrency = raw.concurrency;
  }

  let timeoutMs: number = CHROME_BATCH_LIMITS.defaultTimeoutMs;
  if (raw.timeoutMs !== undefined) {
    if (
      typeof raw.timeoutMs !== 'number' ||
      !isIntegerInRange(raw.timeoutMs, 1, CHROME_BATCH_LIMITS.maxTimeoutMs)
    ) {
      return {
        ok: false,
        error: `timeoutMs must be an integer between 1 and ${CHROME_BATCH_LIMITS.maxTimeoutMs}.`,
      };
    }
    timeoutMs = raw.timeoutMs;
  }

  let continueOnError = true;
  if (raw.continueOnError !== undefined) {
    if (typeof raw.continueOnError !== 'boolean') {
      return { ok: false, error: 'continueOnError must be a boolean.' };
    }
    continueOnError = raw.continueOnError;
  }

  return {
    ok: true,
    request: { targets, tool, args, concurrency, timeoutMs, continueOnError },
  };
}

class BatchTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BatchTimeoutError('timeout')), timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Run the batch with a bounded worker pool. Results keep target order so
 * callers can correlate them with `request.targets`.
 *
 * `continueOnError: false` stops *scheduling* new work after the first failure;
 * already-running calls finish, and every unstarted target is reported as an
 * error with a `skipped:` message. The batch itself never rejects because of a
 * child failure.
 */
export async function runChromeBatch(
  request: ChromeBatchRequest,
  dispatch: ChromeBatchDispatch,
): Promise<ChromeBatchRunResult> {
  const { targets, tool, args, concurrency, timeoutMs, continueOnError } = request;
  const results: Array<ChromeBatchResultEntry | undefined> = new Array(targets.length);
  let cursor = 0;
  let stopScheduling = false;

  const runOne = async (index: number): Promise<void> => {
    const instanceId = targets[index];
    const startedAt = Date.now();
    let outcome: ChromeBatchCallOutcome;
    try {
      outcome = await withTimeout(dispatch(instanceId, tool, args, timeoutMs), timeoutMs);
    } catch (error) {
      if (error instanceof BatchTimeoutError) {
        outcome = { ok: false, timeout: true, error: `timed out after ${timeoutMs}ms` };
      } else {
        outcome = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    const elapsedMs = Math.max(0, Date.now() - startedAt);
    if (outcome.ok) {
      results[index] = { instanceId, status: 'ok', elapsedMs, result: outcome.result };
      return;
    }

    const status: ChromeBatchStatus = outcome.timeout ? 'timeout' : 'error';
    results[index] = {
      instanceId,
      status,
      elapsedMs,
      ...(outcome.result !== undefined ? { result: outcome.result } : {}),
      error: outcome.error || (status === 'timeout' ? `timed out after ${timeoutMs}ms` : 'failed'),
    };
    if (!continueOnError) stopScheduling = true;
  };

  const worker = async (): Promise<void> => {
    while (!stopScheduling) {
      const index = cursor;
      cursor += 1;
      if (index >= targets.length) return;
      await runOne(index);
    }
  };

  const workerCount = Math.min(concurrency, targets.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  for (let index = 0; index < targets.length; index += 1) {
    if (!results[index]) {
      results[index] = {
        instanceId: targets[index],
        status: 'error',
        elapsedMs: 0,
        error: 'skipped: continueOnError=false after an earlier failure',
      };
    }
  }

  const summary: ChromeBatchSummary = { total: targets.length, ok: 0, error: 0, timeout: 0 };
  for (const entry of results as ChromeBatchResultEntry[]) {
    summary[entry.status] += 1;
  }

  return { summary, results: results as ChromeBatchResultEntry[] };
}
