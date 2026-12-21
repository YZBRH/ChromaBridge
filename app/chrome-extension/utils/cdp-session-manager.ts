type OwnerTag = string;

interface TabSessionState {
  refCount: number;
  owners: Set<OwnerTag>;
  attachedByUs: boolean;
}

const DEBUGGER_PROTOCOL_VERSION = '1.3';

/**
 * chrome.debugger calls occasionally never settle (tab discarded mid-attach,
 * renderer swap). Bound them so a stale attach/detach cannot wedge the
 * per-tab serialization chain forever.
 */
const DEBUGGER_OP_TIMEOUT_MS = 4000;

/**
 * Default deadline for a single CDP command. A hung Network.enable/disable or
 * Page.captureScreenshot would otherwise hold the captureOperationChain (and in
 * turn the MV3 keepalive) forever. Configurable per manager instance.
 */
export const DEFAULT_COMMAND_TIMEOUT_MS = 5000;

/** Raised when chrome.debugger.sendCommand does not settle before its deadline. */
export class CDPCommandTimeoutError extends Error {
  constructor(
    public readonly tabId: number,
    public readonly method: string,
    public readonly timeoutMs: number,
  ) {
    super(`CDP command ${method} timed out after ${timeoutMs}ms (tab ${tabId})`);
    this.name = 'CDPCommandTimeoutError';
  }
}

export interface CDPSessionManagerOptions {
  /** Per-command deadline in milliseconds. Defaults to 5000. */
  commandTimeoutMs?: number;
}

function withDebuggerTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${DEBUGGER_OP_TIMEOUT_MS}ms`)),
        DEBUGGER_OP_TIMEOUT_MS,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function normalizeTimeout(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_COMMAND_TIMEOUT_MS;
  }
  return Math.max(1, Math.floor(value));
}

/** Chrome's error when a command is sent to a session that no longer exists. */
function isNotAttachedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not attached/i.test(message);
}

/**
 * Chrome can also report "Detached while handling command" when the debugger
 * attachment disappears between dispatch and reply. This is recoverable in the
 * same way as "not attached": reacquire the attachment and retry exactly once.
 */
function isDetachedWhileHandlingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /detached while handling command/i.test(message);
}

function isRecoverableDetachError(error: unknown): boolean {
  return isNotAttachedError(error) || isDetachedWhileHandlingError(error);
}

export class CDPSessionManager {
  private sessions = new Map<number, TabSessionState>();
  private commandTimeoutMs: number;

  /**
   * Per-tab serialization chain. attach() and detach() both await
   * chrome.debugger.getTargets()/attach()/detach(), so without a lock two
   * concurrent tool calls on the same tab can observe stale state, attach
   * twice, or drop the refcount below zero. Every state mutation for a tab runs
   * through this chain.
   */
  private tabLocks = new Map<number, Promise<unknown>>();

  /** Same-owner attach calls in flight, keyed `${tabId}:${owner}`. */
  private inflightAttach = new Map<string, Promise<void>>();

  private detachListener: ((source: chrome.debugger.Debuggee) => void) | undefined;

  constructor(options: CDPSessionManagerOptions = {}) {
    this.commandTimeoutMs = normalizeTimeout(options.commandTimeoutMs);
    this.ensureDetachListener();
  }

  /** Update the per-command deadline (minimum 1ms). */
  setCommandTimeoutMs(timeoutMs: number): void {
    this.commandTimeoutMs = normalizeTimeout(timeoutMs);
  }

  /** Current per-command deadline in milliseconds. */
  getCommandTimeoutMs(): number {
    return this.commandTimeoutMs;
  }

  /**
   * Run an operation exclusively for one tab, after every previously enqueued
   * operation for that tab has settled.
   */
  private runExclusive<T>(tabId: number, operation: () => Promise<T>): Promise<T> {
    const previous = this.tabLocks.get(tabId) ?? Promise.resolve();
    // Run regardless of whether the previous operation resolved or rejected.
    const run = previous.then(operation, operation);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.tabLocks.set(tabId, tail);
    void tail.then(() => {
      // Only clean up if no newer operation was enqueued behind us.
      if (this.tabLocks.get(tabId) === tail) this.tabLocks.delete(tabId);
    });
    return run;
  }

  /**
   * Subscribe to chrome.debugger.onDetach exactly once per manager instance.
   *
   * Chrome can drop our attachment without us calling detach() (user cancels
   * the infobar, the renderer swaps, the tab is discarded). Without this
   * listener the stale session would keep reporting attachedByUs and every
   * later sendCommand would fail. A service-worker restart destroys the old
   * context together with its listeners, so re-subscribing on the new instance
   * is required rather than a duplicate.
   */
  private ensureDetachListener(): void {
    if (this.detachListener) return;
    if (typeof chrome === 'undefined' || !chrome.debugger?.onDetach) return;
    const listener = (source: chrome.debugger.Debuggee) => {
      if (typeof source?.tabId === 'number') this.sessions.delete(source.tabId);
    };
    this.detachListener = listener;
    chrome.debugger.onDetach.addListener(listener);
  }

  private getState(tabId: number): TabSessionState | undefined {
    return this.sessions.get(tabId);
  }

  private setState(tabId: number, state: TabSessionState) {
    this.sessions.set(tabId, state);
  }

  async attach(tabId: number, owner: OwnerTag = 'unknown'): Promise<void> {
    this.ensureDetachListener();

    // Concurrent attaches from the same owner must share one in-flight
    // operation instead of queueing a second ref that the caller never
    // balances. This is both a correctness and a refcount-leak fix.
    const key = `${tabId}:${owner}`;
    const existing = this.inflightAttach.get(key);
    if (existing) return existing;

    const tracked = this.runExclusive(tabId, () => this.attachUnlocked(tabId, owner)).finally(
      () => {
        if (this.inflightAttach.get(key) === tracked) this.inflightAttach.delete(key);
      },
    );
    this.inflightAttach.set(key, tracked);
    return tracked;
  }

  private async attachUnlocked(tabId: number, owner: OwnerTag): Promise<void> {
    const state = this.getState(tabId);
    if (state && state.attachedByUs) {
      // A repeated attach from the same owner is a no-op, not another ref.
      if (state.owners.has(owner)) return;
      state.refCount += 1;
      state.owners.add(owner);
      return;
    }

    // Check existing attachments
    const targets = await withDebuggerTimeout(
      chrome.debugger.getTargets(),
      'chrome.debugger.getTargets',
    );
    const existing = targets.find((t) => t.tabId === tabId && t.attached);
    if (existing) {
      if (existing.extensionId === chrome.runtime.id) {
        // Already attached by us (e.g., previous tool). Adopt and refcount.
        if (state?.owners.has(owner)) return;
        this.setState(tabId, {
          refCount: state ? state.refCount + 1 : 1,
          owners: new Set([...(state?.owners || []), owner]),
          attachedByUs: true,
        });
        return;
      }
      // Another client (DevTools/other extension) is attached
      throw new Error(
        `Debugger is already attached to tab ${tabId} by another client (e.g., DevTools/extension)`,
      );
    }

    // Attach freshly
    await withDebuggerTimeout(
      chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION),
      'chrome.debugger.attach',
    );
    this.setState(tabId, { refCount: 1, owners: new Set([owner]), attachedByUs: true });
  }

  /**
   * Whether a live attachment is held by the given owner tag. Used by tools
   * that must not disturb another tool's persistent emulation state.
   */
  hasOwner(tabId: number, owner: OwnerTag): boolean {
    const state = this.getState(tabId);
    return Boolean(state?.attachedByUs && state.owners.has(owner) && state.refCount > 0);
  }

  async detach(tabId: number, owner: OwnerTag = 'unknown'): Promise<void> {
    // Serialize against attach and other detaches for the same tab.
    return this.runExclusive(tabId, () => this.detachUnlocked(tabId, owner));
  }

  private async detachUnlocked(tabId: number, owner: OwnerTag): Promise<void> {
    const state = this.getState(tabId);
    if (!state) return; // Nothing to do

    // Update ownership/refcount
    if (state.owners.has(owner)) state.owners.delete(owner);
    state.refCount = Math.max(0, state.refCount - 1);

    if (state.refCount > 0) {
      // Still in use by other owners
      return;
    }

    // We are the last owner
    try {
      if (state.attachedByUs) {
        await withDebuggerTimeout(chrome.debugger.detach({ tabId }), 'chrome.debugger.detach');
      }
    } catch (e) {
      // Best-effort detach; ignore
    } finally {
      this.sessions.delete(tabId);
    }
  }

  /**
   * Convenience wrapper: ensures attach before fn, and balanced detach after.
   */
  async withSession<T>(tabId: number, owner: OwnerTag, fn: () => Promise<T>): Promise<T> {
    await this.attach(tabId, owner);
    try {
      return await fn();
    } finally {
      await this.detach(tabId, owner);
    }
  }

  /**
   * Send a CDP command. Requires that this manager has attached to the tab.
   * If not attached by us, will attempt a one-shot attach around the call.
   *
   * Every dispatch is bounded by `commandTimeoutMs`. On timeout the tab session
   * is cleared and the debugger is detached best-effort, so a wedged command
   * cannot keep the capture chain (or the MV3 keepalive) pinned forever.
   */
  async sendCommand<T = any>(tabId: number, method: string, params?: object): Promise<T> {
    const state = this.getState(tabId);
    if (state && state.attachedByUs) {
      try {
        return await this.sendCommandWithTimeout<T>(tabId, method, params);
      } catch (error) {
        if (error instanceof CDPCommandTimeoutError) {
          this.handleCommandTimeout(tabId);
          throw error;
        }
        if (!isRecoverableDetachError(error)) throw error;
        // Our attachment vanished without an onDetach we could act on (or the
        // event has not been delivered yet). Re-attach once, keeping the
        // existing owners/refcount, and retry the command exactly once.
        try {
          await this.reacquire(tabId);
        } catch (attachError) {
          this.sessions.delete(tabId);
          throw attachError;
        }
        try {
          return await this.sendCommandWithTimeout<T>(tabId, method, params);
        } catch (retryError) {
          if (retryError instanceof CDPCommandTimeoutError) {
            this.handleCommandTimeout(tabId);
          }
          throw retryError;
        }
      }
    }
    // Fallback: temporary session
    return await this.withSession<T>(tabId, `send:${method}`, async () => {
      try {
        return await this.sendCommandWithTimeout<T>(tabId, method, params);
      } catch (error) {
        if (error instanceof CDPCommandTimeoutError) {
          this.handleCommandTimeout(tabId);
        }
        throw error;
      }
    });
  }

  /**
   * Dispatch one command with a hard deadline. The underlying chrome.debugger
   * promise cannot be cancelled; it is abandoned (its eventual settlement is
   * ignored) once the race rejects.
   */
  private async sendCommandWithTimeout<T>(
    tabId: number,
    method: string,
    params?: object,
  ): Promise<T> {
    const timeoutMs = this.commandTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return (await Promise.race([
        chrome.debugger.sendCommand({ tabId }, method, params) as Promise<T>,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new CDPCommandTimeoutError(tabId, method, timeoutMs)),
            timeoutMs,
          );
        }),
      ])) as T;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Clear the (now suspect) session synchronously and detach best-effort.
   * Detach is bounded by DEBUGGER_OP_TIMEOUT_MS and deliberately not awaited so
   * the caller observes the command deadline, not deadline + detach latency.
   */
  private handleCommandTimeout(tabId: number): void {
    const state = this.sessions.get(tabId);
    this.sessions.delete(tabId);
    if (!state?.attachedByUs) return;
    void withDebuggerTimeout(chrome.debugger.detach({ tabId }), 'chrome.debugger.detach').catch(
      () => undefined,
    );
  }

  /**
   * Restore an attachment that Chrome dropped underneath us. The caller keeps
   * the existing session state (owners/refcount); only the debugger attachment
   * is recreated when it is gone.
   */
  private async reacquire(tabId: number): Promise<void> {
    const targets = await withDebuggerTimeout(
      chrome.debugger.getTargets(),
      'chrome.debugger.getTargets',
    );
    const existing = targets.find((t) => t.tabId === tabId && t.attached);
    if (existing && existing.extensionId !== chrome.runtime.id) {
      throw new Error(
        `Debugger is already attached to tab ${tabId} by another client (e.g., DevTools/extension)`,
      );
    }
    if (!existing) {
      await withDebuggerTimeout(
        chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION),
        'chrome.debugger.attach',
      );
    }
  }
}

export const cdpSessionManager = new CDPSessionManager();
