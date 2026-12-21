/**
 * Small per-key serial queue used by chrome_screenshot.
 *
 * Chrome's screenshot pipeline is not safe to drive concurrently on one tab:
 * overlapping Page.captureScreenshot / captureVisibleTab calls contending for
 * the same surface can stall for many seconds. Serializing per tab (and per
 * window for captureVisibleTab) keeps each operation's latency bounded.
 *
 * The queue also supports cancellation for queued (not yet running) work and
 * an optional per-operation timeout so callers get an error instead of
 * hanging until the MCP client gives up.
 */

export class ScreenshotAbortError extends Error {
  name = 'ScreenshotAbortError';
  constructor(message = 'Screenshot operation was cancelled') {
    super(message);
  }
}

export interface ScreenshotQueueRunOptions {
  /** Cancel this operation if aborted while it is still queued. */
  signal?: AbortSignal;
  /** Reject with a timeout error if the operation runs longer than this. */
  timeoutMs?: number;
  /** Receives how long the operation waited behind other work. */
  onWait?: (waitedMs: number) => void;
}

function now(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  if (!Number.isFinite(ms) || ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${ms}ms`)),
        Math.max(1, ms),
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

interface QueueState {
  tail: Promise<void>;
  pending: number;
  controllers: Set<AbortController>;
}

export class SerialScreenshotQueue {
  private chains = new Map<string, QueueState>();

  /** Number of operations queued or running for `key` (including the caller if enqueued). */
  pending(key: string): number {
    return this.chains.get(key)?.pending ?? 0;
  }

  /** Cancel operations for `key` that have not started yet. */
  cancel(key: string, reason?: string): void {
    const state = this.chains.get(key);
    if (!state) return;
    for (const controller of state.controllers) controller.abort(reason);
  }

  cancelAll(reason?: string): void {
    for (const key of this.chains.keys()) this.cancel(key, reason);
  }

  run<T>(
    key: string,
    operation: () => Promise<T>,
    options: ScreenshotQueueRunOptions = {},
  ): Promise<T> {
    const controller = new AbortController();
    const external = options.signal;
    if (controller.signal.aborted || external?.aborted) {
      return Promise.reject(new ScreenshotAbortError());
    }

    let state = this.chains.get(key);
    if (!state) {
      state = { tail: Promise.resolve(), pending: 0, controllers: new Set() };
      this.chains.set(key, state);
    }
    const current = state;
    current.pending += 1;
    current.controllers.add(controller);

    let started = false;
    let settled = false;
    let rejectQueued: ((error: Error) => void) | undefined;

    const abortWhileQueued = () => {
      if (started || settled) return;
      settled = true;
      const reject = rejectQueued;
      // Reject outside the AbortSignal dispatch: some embedders (and jsdom)
      // report listener exceptions as uncaught even when the listener only
      // settles a promise.
      queueMicrotask(() => reject?.(new ScreenshotAbortError()));
    };
    controller.signal.addEventListener('abort', abortWhileQueued, { once: true });

    const waitStart = now();
    const run = current.tail.then(async () => {
      if (settled) return undefined as unknown as T;
      if (controller.signal.aborted) {
        settled = true;
        throw new ScreenshotAbortError();
      }
      started = true;
      options.onWait?.(Math.max(0, now() - waitStart));
      const work = operation();
      return options.timeoutMs
        ? await withTimeout(work, options.timeoutMs, 'Screenshot operation')
        : await work;
    });

    // Keep the chain alive regardless of this operation's outcome.
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    current.tail = tail;

    const onExternalAbort = () => controller.abort((external as AbortSignal).reason);
    external?.addEventListener('abort', onExternalAbort, { once: true });

    const result = new Promise<T>((resolve, reject) => {
      rejectQueued = reject;
      run.then(resolve, reject);
    });

    return result.finally(() => {
      external?.removeEventListener('abort', onExternalAbort);
      controller.signal.removeEventListener('abort', abortWhileQueued);
      current.pending = Math.max(0, current.pending - 1);
      current.controllers.delete(controller);
      if (current.pending === 0 && this.chains.get(key) === current) {
        this.chains.delete(key);
      }
    });
  }
}

export const screenshotQueue = new SerialScreenshotQueue();
