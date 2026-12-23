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

/**
 * Default lifetime of a debugger pause state before the manager auto-resumes
 * the page. Detaching a paused tab force-resumes it and loses breakpoints, so
 * a pause is allowed to outlive the generic command deadline but is still
 * bounded by this TTL (and by explicit stop/resume from the debugger tools).
 */
export const DEFAULT_PAUSE_TTL_MS = 5 * 60 * 1000;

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

/**
 * Raised when a renderer-dependent tool is invoked on a tab whose main thread
 * is paused in the debugger. Callers should resume/step/stop first instead of
 * blocking behind the paused renderer until the MCP round-trip times out.
 */
export class CDPPagePausedError extends Error {
  constructor(
    public readonly tabId: number,
    public readonly toolName?: string,
  ) {
    super(
      `Page is paused at a debugger breakpoint on tab ${tabId}` +
        (toolName ? ` (${toolName} blocked)` : '') +
        '. 页面已暂停，请先 resume：call chrome_debugger_control with action="resume", ' +
        '"step_over", "step_into", "step_out" or "stop" first.',
    );
    this.name = 'CDPPagePausedError';
  }
}

export interface CDPCommandOptions {
  /** Per-call deadline override in milliseconds (falls back to the manager default). */
  timeoutMs?: number;
}

export interface PauseRegistration {
  /** CDP pause reason (e.g. other, breakpoint, exception, XHR). */
  reason?: string;
  /** Compact, caller-defined pause snapshot (opaque to the manager). */
  snapshot?: unknown;
}

export interface PauseInfo {
  tabId: number;
  pausedAt: number;
  reason?: string;
  snapshot?: unknown;
  ttlMs: number;
}

export type SessionClearedReason = 'detach' | 'tab_closed' | 'timeout' | 'explicit';

export interface CDPSessionManagerOptions {
  /** Per-command deadline in milliseconds. Defaults to 5000. */
  commandTimeoutMs?: number;
  /** Pause TTL before auto-resume in milliseconds. Defaults to 5 minutes. */
  pauseTtlMs?: number;
  /**
   * Keepalive hook acquired while a tab is paused. Defaults to the extension's
   * offscreen keepalive manager (when chrome.offscreen is available).
   */
  acquireKeepalive?: (tag: string) => () => void;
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

function normalizeTtl(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_PAUSE_TTL_MS;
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
  private pauseTtlMs: number;
  private readonly keepaliveAcquire?: (tag: string) => () => void;

  /**
   * Pause registry: tabId -> pause info. A paused tab keeps its debugger
   * attachment across generic command timeouts (auto-detach would force-resume
   * the renderer) and holds a keepalive until resumed, stopped or TTL-expired.
   */
  private pauseStates = new Map<number, PauseInfo>();
  private pauseTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private pauseKeepaliveReleases = new Map<number, () => void>();

  private sessionClearedListeners = new Set<
    (tabId: number, reason: SessionClearedReason) => void
  >();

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
  private tabRemovedListener: ((tabId: number) => void) | undefined;

  constructor(options: CDPSessionManagerOptions = {}) {
    this.commandTimeoutMs = normalizeTimeout(options.commandTimeoutMs);
    this.pauseTtlMs = normalizeTtl(options.pauseTtlMs);
    this.keepaliveAcquire = options.acquireKeepalive;
    this.ensureDetachListener();
    this.ensureTabRemovedListener();
  }

  /**
   * Test/shutdown hook: remove global Chrome listeners and drop all in-memory
   * session, pause, timer and keepalive state. Subscriber callbacks
   * (onSessionCleared/onPauseEnded) stay registered so a singleton hub keeps
   * receiving events after a reset; use dispose() to drop those too.
   */
  resetForTests(): void {
    this.removeGlobalListeners();
    for (const timer of this.pauseTimers.values()) clearTimeout(timer);
    this.pauseTimers.clear();
    for (const release of this.pauseKeepaliveReleases.values()) {
      try {
        release();
      } catch {
        // ignore keepalive release failures
      }
    }
    this.pauseKeepaliveReleases.clear();
    this.pauseStates.clear();
    this.sessions.clear();
    this.inflightAttach.clear();
    this.tabLocks.clear();
  }

  /** Full teardown for tests: reset state and drop all subscriber callbacks. */
  dispose(): void {
    this.resetForTests();
    this.sessionClearedListeners.clear();
    this.pauseEndedListeners.clear();
  }

  private removeGlobalListeners(): void {
    if (
      this.detachListener &&
      typeof chrome !== 'undefined' &&
      typeof chrome.debugger?.onDetach?.removeListener === 'function'
    ) {
      chrome.debugger.onDetach.removeListener(this.detachListener);
    }
    this.detachListener = undefined;
    if (
      this.tabRemovedListener &&
      typeof chrome !== 'undefined' &&
      typeof chrome.tabs?.onRemoved?.removeListener === 'function'
    ) {
      chrome.tabs.onRemoved.removeListener(this.tabRemovedListener);
    }
    this.tabRemovedListener = undefined;
  }

  /** Update the per-command deadline (minimum 1ms). */
  setCommandTimeoutMs(timeoutMs: number): void {
    this.commandTimeoutMs = normalizeTimeout(timeoutMs);
  }

  /** Current per-command deadline in milliseconds. */
  getCommandTimeoutMs(): number {
    return this.commandTimeoutMs;
  }

  /** Update the pause TTL (minimum 1ms). Existing pause timers are rescheduled. */
  setPauseTtlMs(ttlMs: number): void {
    this.pauseTtlMs = normalizeTtl(ttlMs);
    for (const tabId of this.pauseStates.keys()) this.schedulePauseTtl(tabId);
  }

  /** Current pause TTL in milliseconds. */
  getPauseTtlMs(): number {
    return this.pauseTtlMs;
  }

  /**
   * Subscribe to session cleanup (external detach, tab close, timeout detach,
   * or last-owner detach). Returns an unsubscribe function.
   */
  onSessionCleared(listener: (tabId: number, reason: SessionClearedReason) => void): () => void {
    this.sessionClearedListeners.add(listener);
    return () => this.sessionClearedListeners.delete(listener);
  }

  private notifySessionCleared(tabId: number, reason: SessionClearedReason): void {
    for (const listener of Array.from(this.sessionClearedListeners)) {
      try {
        listener(tabId, reason);
      } catch (error) {
        console.warn('CDPSessionManager: session cleanup listener failed:', error);
      }
    }
  }

  // ==================== Pause registry ====================

  /** Register (or refresh) that a tab is paused in the debugger. */
  markPaused(tabId: number, registration: PauseRegistration = {}): void {
    const existing = this.pauseStates.get(tabId);
    const info: PauseInfo = {
      tabId,
      // Each markPaused is a fresh pause registration: refresh both timestamps
      // and TTL so a stale TTL/identity cannot clear a newer pause.
      pausedAt: Date.now(),
      reason: registration.reason ?? existing?.reason,
      snapshot: registration.snapshot ?? existing?.snapshot,
      ttlMs: this.pauseTtlMs,
    };
    this.pauseStates.set(tabId, info);
    this.acquirePauseKeepalive(tabId);
    this.schedulePauseTtl(tabId);
  }

  /** Clear a tab's pause registration, releasing timers and keepalive. */
  markResumed(tabId: number): void {
    this.clearPauseState(tabId);
  }

  /** Whether the tab's main thread is currently registered as debugger-paused. */
  isPaused(tabId: number): boolean {
    return this.pauseStates.has(tabId);
  }

  /** Pause details for a tab, if paused. */
  getPauseInfo(tabId: number): PauseInfo | undefined {
    return this.pauseStates.get(tabId);
  }

  /** All tabs currently registered as paused. */
  getPausedTabIds(): number[] {
    return Array.from(this.pauseStates.keys());
  }

  /** Throw CDPPagePausedError when the tab is paused. */
  assertNotPaused(tabId: number, toolName?: string): void {
    if (this.pauseStates.has(tabId)) throw new CDPPagePausedError(tabId, toolName);
  }

  private schedulePauseTtl(tabId: number): void {
    const existing = this.pauseTimers.get(tabId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pauseTimers.delete(tabId);
      void this.handlePauseTtlExpired(tabId);
    }, this.pauseTtlMs);
    this.pauseTimers.set(tabId, timer);
  }

  /**
   * TTL recovery: best-effort resume the paused renderer, then release the
   * pause registration. Unlike a generic command timeout this keeps the
   * attachment (owned by the debugger tools) in place.
   */
  private async handlePauseTtlExpired(tabId: number): Promise<void> {
    const captured = this.pauseStates.get(tabId);
    if (!captured) return;
    const state = this.sessions.get(tabId);
    if (state?.attachedByUs) {
      try {
        await this.sendCommand(tabId, 'Debugger.resume', undefined, { timeoutMs: 2000 });
      } catch (error) {
        console.warn(
          `CDPSessionManager: pause TTL auto-resume failed for tab ${tabId}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    // While Debugger.resume was in flight a new Debugger.paused may have
    // refreshed the registration (markPaused creates a new info object) or the
    // pause may already have been cleared. Only clear the exact registration
    // this TTL expired for; never wipe a newer pause, its timer/keepalive or
    // fire a bogus pauseEnded.
    if (this.pauseStates.get(tabId) !== captured) return;
    // Clear the registration even if no resumed event arrives; clearPauseState
    // notifies pauseEnded listeners so the debugger tools can sync their state.
    this.clearPauseState(tabId);
  }

  private clearPauseState(tabId: number): void {
    const wasPaused = this.pauseStates.has(tabId);
    const timer = this.pauseTimers.get(tabId);
    if (timer) {
      clearTimeout(timer);
      this.pauseTimers.delete(tabId);
    }
    const release = this.pauseKeepaliveReleases.get(tabId);
    this.pauseKeepaliveReleases.delete(tabId);
    if (release) {
      try {
        release();
      } catch {
        // ignore keepalive release failures
      }
    }
    this.pauseStates.delete(tabId);
    if (wasPaused) this.notifyPauseEnded(tabId);
  }

  private acquirePauseKeepalive(tabId: number): void {
    if (this.pauseKeepaliveReleases.has(tabId)) return;
    const tag = `debugger-pause:${tabId}`;
    if (this.keepaliveAcquire) {
      try {
        this.pauseKeepaliveReleases.set(tabId, this.keepaliveAcquire(tag));
      } catch {
        // keepalive is best-effort
      }
      return;
    }
    if (typeof chrome === 'undefined' || !(chrome as any).offscreen) return;
    void import('../entrypoints/background/keepalive-manager')
      .then(({ acquireKeepalive }) => {
        // Resumed before the lazy import resolved: don't leak a reference.
        if (!this.pauseStates.has(tabId)) return;
        if (this.pauseKeepaliveReleases.has(tabId)) return;
        this.pauseKeepaliveReleases.set(tabId, acquireKeepalive(tag));
      })
      .catch(() => undefined);
  }

  /** Hook for the debugger state module (pause ended by TTL). */
  private pauseEndedListeners = new Set<(tabId: number) => void>();
  onPauseEnded(listener: (tabId: number) => void): () => void {
    this.pauseEndedListeners.add(listener);
    return () => this.pauseEndedListeners.delete(listener);
  }
  private notifyPauseEnded(tabId: number): void {
    for (const listener of Array.from(this.pauseEndedListeners)) {
      try {
        listener(tabId);
      } catch {
        // ignore
      }
    }
  }

  // ==================== Session lifecycle ====================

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
      if (typeof source?.tabId !== 'number') return;
      const tabId = source.tabId;
      this.sessions.delete(tabId);
      this.clearPauseState(tabId);
      this.notifySessionCleared(tabId, 'detach');
    };
    this.detachListener = listener;
    chrome.debugger.onDetach.addListener(listener);
  }

  /** Clean up per-tab state (breakpoints/pause) when a tab closes. */
  private ensureTabRemovedListener(): void {
    if (this.tabRemovedListener) return;
    if (typeof chrome === 'undefined' || !chrome.tabs?.onRemoved) return;
    const listener = (tabId: number) => {
      this.sessions.delete(tabId);
      this.clearPauseState(tabId);
      this.notifySessionCleared(tabId, 'tab_closed');
    };
    this.tabRemovedListener = listener;
    chrome.tabs.onRemoved.addListener(listener);
  }

  private getState(tabId: number): TabSessionState | undefined {
    return this.sessions.get(tabId);
  }

  private setState(tabId: number, state: TabSessionState) {
    this.sessions.set(tabId, state);
  }

  async attach(tabId: number, owner: OwnerTag = 'unknown'): Promise<void> {
    this.ensureDetachListener();
    this.ensureTabRemovedListener();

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
    // A detach from an owner that does not hold the session (already detached,
    // repeated stop, or a different tool owner) must not consume another
    // owner's reference or tear down their attachment.
    if (!state.owners.has(owner)) return;

    // Update ownership/refcount
    state.owners.delete(owner);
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
      this.clearPauseState(tabId);
      this.notifySessionCleared(tabId, 'explicit');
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
   * Every dispatch is bounded by `commandTimeoutMs` (or a per-call
   * `options.timeoutMs` override). On timeout the tab session is cleared and
   * the debugger is detached best-effort, so a wedged command cannot keep the
   * capture chain (or the MV3 keepalive) pinned forever. The one exception is a
   * debugger-paused tab: detaching would force-resume the renderer and lose
   * breakpoints, so the session is kept and the pause TTL / explicit stop
   * handles recovery.
   */
  async sendCommand<T = any>(
    tabId: number,
    method: string,
    params?: object,
    options?: CDPCommandOptions,
  ): Promise<T> {
    const timeoutMs =
      options?.timeoutMs !== undefined
        ? normalizeTimeout(options.timeoutMs)
        : this.commandTimeoutMs;
    const state = this.getState(tabId);
    if (state && state.attachedByUs) {
      try {
        return await this.sendCommandWithTimeout<T>(tabId, method, params, timeoutMs);
      } catch (error) {
        if (error instanceof CDPCommandTimeoutError) {
          this.handleCommandTimeout(tabId, method);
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
          return await this.sendCommandWithTimeout<T>(tabId, method, params, timeoutMs);
        } catch (retryError) {
          if (retryError instanceof CDPCommandTimeoutError) {
            this.handleCommandTimeout(tabId, method);
          }
          throw retryError;
        }
      }
    }
    // Fallback: temporary session
    return await this.withSession<T>(tabId, `send:${method}`, async () => {
      try {
        return await this.sendCommandWithTimeout<T>(tabId, method, params, timeoutMs);
      } catch (error) {
        if (error instanceof CDPCommandTimeoutError) {
          this.handleCommandTimeout(tabId, method);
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
    params: object | undefined,
    timeoutMs: number,
  ): Promise<T> {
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
   *
   * When the tab is paused we deliberately do NOT detach: detaching resumes the
   * renderer and drops breakpoints. The pause TTL or an explicit stop tool
   * performs recovery instead.
   */
  private handleCommandTimeout(tabId: number, _method?: string): void {
    if (this.pauseStates.has(tabId)) return;
    const state = this.sessions.get(tabId);
    this.sessions.delete(tabId);
    this.clearPauseState(tabId);
    if (state?.attachedByUs) {
      void withDebuggerTimeout(chrome.debugger.detach({ tabId }), 'chrome.debugger.detach').catch(
        () => undefined,
      );
    }
    this.notifySessionCleared(tabId, 'timeout');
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
