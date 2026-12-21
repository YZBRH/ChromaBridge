/**
 * @fileoverview Early trigger event buffer (MV3 cold-start safety).
 *
 * Problem: Record-Replay V3 trigger handlers register their chrome listeners
 * only after the async bootstrap (recovery + storage) completes. If the service
 * worker was started *by* a navigation / context-menu / command / alarm event,
 * that event fired before any listener existed and was lost.
 *
 * Solution: `initEarlyTriggerBuffer()` is called synchronously at worker
 * startup. It registers the relevant chrome listeners immediately and queues
 * events. Once TriggerManager has installed trigger specs, `handoff()` replays
 * the buffered events in order through the owning handlers, then removes the
 * temporary listeners.
 *
 * Double-runs are prevented by TriggerManager's per-trigger event dedupe: an
 * event delivered live during bootstrap and replayed from the buffer carries
 * the same eventKey and only enqueues once.
 */

import type { TriggerDispatchEvent } from './trigger-handler';

type Logger = Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;

export type EarlyTriggerMode = 'buffering' | 'draining' | 'stopped';

export interface EarlyTriggerBufferDeps {
  logger?: Logger;
  /** Maximum queued events; oldest are dropped first. Default 500. */
  maxPending?: number;
  /** Clock injection for tests. */
  now?: () => number;
}

export interface EarlyTriggerBuffer {
  readonly mode: EarlyTriggerMode;
  /** Buffered events, in capture order. */
  getPending(): ReadonlyArray<TriggerDispatchEvent>;
  size(): number;
  /**
   * Stop buffering and replay queued events in order. Resolves with the number
   * of replayed events. Subsequent events are ignored (handler listeners are
   * expected to be installed by now).
   */
  handoff(dispatch: (event: TriggerDispatchEvent) => unknown | Promise<unknown>): Promise<number>;
  /** Remove listeners and drop queued events. */
  stop(): void;
}

interface ListenerRegistration {
  remove: () => void;
}

export const EARLY_TRIGGER_MAX_PENDING = 500;

/** Alarm prefixes owned by RR-V3 (once / cron / interval). */
const RR_V3_ALARM_PREFIX = 'rr_v3_';
const RR_V3_CONTEXT_MENU_PREFIX = 'rr_v3_';

let seqCounter = 0;

export function createEarlyTriggerBuffer(deps: EarlyTriggerBufferDeps = {}): EarlyTriggerBuffer {
  const logger = deps.logger ?? console;
  const maxPending = Math.max(1, Math.floor(deps.maxPending ?? EARLY_TRIGGER_MAX_PENDING));
  const now = deps.now ?? (() => Date.now());

  let mode: EarlyTriggerMode = 'buffering';
  let pending: TriggerDispatchEvent[] = [];
  const registrations: ListenerRegistration[] = [];

  function nextEvent<T extends TriggerDispatchEvent>(event: Omit<T, 'seq' | 'receivedAt'>): T {
    seqCounter += 1;
    return {
      ...(event as object),
      seq: seqCounter,
      receivedAt: now(),
    } as T;
  }

  function enqueue(event: TriggerDispatchEvent): void {
    if (mode !== 'buffering') return; // handlers own the live path now
    pending.push(event);
    if (pending.length > maxPending) {
      const dropped = pending.length - maxPending;
      pending = pending.slice(dropped);
      logger.warn(`[EarlyTriggerBuffer] Dropped ${dropped} oldest buffered trigger event(s)`);
    }
  }

  function addListener<K extends string>(
    source: any,
    eventName: K,
    handler: (...args: any[]) => void,
  ): void {
    try {
      const emitter = source?.[eventName];
      if (!emitter?.addListener) return;
      emitter.addListener(handler);
      registrations.push({
        remove: () => {
          try {
            emitter.removeListener?.(handler);
          } catch {
            // ignore
          }
        },
      });
    } catch (e) {
      logger.debug(`[EarlyTriggerBuffer] Failed to register ${String(eventName)} listener:`, e);
    }
  }

  const chromeAny = (globalThis as { chrome?: any }).chrome;

  // Sorted by capture order relative to each other is not meaningful across
  // event types; seq preserves the order callbacks actually execute.

  addListener(chromeAny?.commands, 'onCommand', (command: string, tab?: chrome.tabs.Tab) => {
    if (typeof command !== 'string' || !command) return;
    enqueue(
      nextEvent<Extract<TriggerDispatchEvent, { kind: 'command' }>>({
        kind: 'command',
        command,
        sourceTabId: tab?.id,
        sourceUrl: tab?.url,
      }),
    );
  });

  addListener(
    chromeAny?.contextMenus,
    'onClicked',
    (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => {
      const menuItemId = info?.menuItemId;
      if (typeof menuItemId !== 'string' || !menuItemId.startsWith(RR_V3_CONTEXT_MENU_PREFIX)) {
        return;
      }
      enqueue(
        nextEvent<Extract<TriggerDispatchEvent, { kind: 'contextMenu' }>>({
          kind: 'contextMenu',
          menuItemId,
          sourceTabId: tab?.id,
          sourceUrl: info?.pageUrl ?? tab?.url,
        }),
      );
    },
  );

  addListener(
    chromeAny?.webNavigation,
    'onCompleted',
    (details: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
      if (!details || details.frameId !== 0) return;
      if (typeof details.url !== 'string' || !details.url) return;
      enqueue(
        nextEvent<Extract<TriggerDispatchEvent, { kind: 'url' }>>({
          kind: 'url',
          url: details.url,
          sourceTabId: details.tabId,
        }),
      );
    },
  );

  addListener(chromeAny?.alarms, 'onAlarm', (alarm: chrome.alarms.Alarm) => {
    const alarmName = alarm?.name;
    if (typeof alarmName !== 'string' || !alarmName.startsWith(RR_V3_ALARM_PREFIX)) return;
    enqueue(
      nextEvent<Extract<TriggerDispatchEvent, { kind: 'alarm' }>>({
        kind: 'alarm',
        alarmName,
      }),
    );
  });

  function stop(): void {
    if (mode === 'stopped') return;
    mode = 'stopped';
    pending = [];
    for (const reg of registrations.splice(0)) {
      try {
        reg.remove();
      } catch {
        // ignore
      }
    }
  }

  return {
    get mode() {
      return mode;
    },
    getPending() {
      return pending.slice();
    },
    size() {
      return pending.length;
    },
    async handoff(dispatch) {
      if (mode !== 'buffering') return 0;
      mode = 'draining';
      const queued = pending;
      pending = [];

      let replayed = 0;
      for (const event of queued) {
        try {
          await dispatch(event);
          replayed += 1;
        } catch (e) {
          logger.warn('[EarlyTriggerBuffer] Failed to replay buffered trigger event:', e);
        }
      }

      // Handlers are installed by now; remove the temporary listeners.
      mode = 'stopped';
      for (const reg of registrations.splice(0)) {
        try {
          reg.remove();
        } catch {
          // ignore
        }
      }
      return replayed;
    },
    stop,
  };
}

// ==================== Singleton wiring ====================

let singleton: EarlyTriggerBuffer | null = null;

/**
 * Register the early trigger listeners. MUST be called synchronously during
 * background startup (before the async V3 bootstrap).
 */
export function initEarlyTriggerBuffer(deps?: EarlyTriggerBufferDeps): EarlyTriggerBuffer {
  if (!singleton) {
    singleton = createEarlyTriggerBuffer(deps);
  }
  return singleton;
}

/** Get the singleton, creating (and listening) on first use. */
export function getEarlyTriggerBuffer(): EarlyTriggerBuffer {
  return singleton ?? initEarlyTriggerBuffer();
}

/** Test helper: drop the singleton and its listeners. */
export function resetEarlyTriggerBufferForTest(): void {
  try {
    singleton?.stop();
  } catch {
    // ignore
  }
  singleton = null;
  seqCounter = 0;
}
