/**
 * @fileoverview Cold-start trigger delivery tests.
 *
 * Simulates an MV3 service worker being woken by a command / context-menu /
 * navigation / alarm event before the async V3 bootstrap has installed trigger
 * specs. The synchronous early buffer must capture the events, replay them in
 * order once specs exist, and avoid double-runs when a live listener races with
 * the replay. One-shot semantics must survive the replay path.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FlowV3 } from '@/entrypoints/background/record-replay-v3/domain/flow';
import type {
  RunEvent,
  RunEventInput,
  RunRecordV3,
} from '@/entrypoints/background/record-replay-v3/domain/events';
import type { TriggerSpec } from '@/entrypoints/background/record-replay-v3/domain/triggers';
import type { RunQueueItem } from '@/entrypoints/background/record-replay-v3/engine/queue/queue';
import type { StoragePort } from '@/entrypoints/background/record-replay-v3/engine/storage/storage-port';
import type { EventsBus } from '@/entrypoints/background/record-replay-v3/engine/transport/events-bus';
import type { RunScheduler } from '@/entrypoints/background/record-replay-v3/engine/queue/scheduler';

import { createTriggerManager } from '@/entrypoints/background/record-replay-v3/engine/triggers/trigger-manager';
import { createCommandTriggerHandlerFactory } from '@/entrypoints/background/record-replay-v3/engine/triggers/command-trigger';
import { createUrlTriggerHandlerFactory } from '@/entrypoints/background/record-replay-v3/engine/triggers/url-trigger';
import { createContextMenuTriggerHandlerFactory } from '@/entrypoints/background/record-replay-v3/engine/triggers/context-menu-trigger';
import { createOnceTriggerHandlerFactory } from '@/entrypoints/background/record-replay-v3/engine/triggers/once-trigger';
import { createCronTriggerHandlerFactory } from '@/entrypoints/background/record-replay-v3/engine/triggers/cron-trigger';
import {
  initEarlyTriggerBuffer,
  resetEarlyTriggerBufferForTest,
} from '@/entrypoints/background/record-replay-v3/engine/triggers/early-trigger-buffer';

// ==================== Mocks ====================

function createSilentLogger(): Pick<Console, 'debug' | 'info' | 'warn' | 'error'> {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

interface Emitter<T extends (...args: any[]) => void> {
  addListener: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
  emit: (...args: Parameters<T>) => void;
  listenerCount: () => number;
}

function createEmitter<T extends (...args: any[]) => void>(): Emitter<T> {
  const listeners = new Set<T>();
  return {
    addListener: vi.fn((cb: T) => {
      listeners.add(cb);
    }),
    removeListener: vi.fn((cb: T) => {
      listeners.delete(cb);
    }),
    emit: (...args: Parameters<T>) => {
      for (const cb of listeners) cb(...args);
    },
    listenerCount: () => listeners.size,
  };
}

interface ChromeMocks {
  onCommand: Emitter<(command: string, tab?: any) => void>;
  onClicked: Emitter<(info: any, tab?: any) => void>;
  onCompleted: Emitter<(details: any) => void>;
  onAlarm: Emitter<(alarm: any) => void>;
  alarmsCreate: ReturnType<typeof vi.fn>;
  menuCreate: ReturnType<typeof vi.fn>;
}

function installChromeMocks(): ChromeMocks {
  const onCommand = createEmitter<(command: string, tab?: any) => void>();
  const onClicked = createEmitter<(info: any, tab?: any) => void>();
  const onCompleted = createEmitter<(details: any) => void>();
  const onAlarm = createEmitter<(alarm: any) => void>();

  const alarmsCreate = vi.fn(() => undefined);
  const menuCreate = vi.fn((_props: unknown, callback?: () => void) => {
    setTimeout(() => callback?.(), 0);
  });

  (globalThis.chrome as any).commands = { onCommand };
  (globalThis.chrome as any).contextMenus = {
    onClicked,
    create: menuCreate,
    remove: vi.fn((_id: string, cb?: () => void) => setTimeout(() => cb?.(), 0)),
  };
  (globalThis.chrome as any).webNavigation = {
    ...(globalThis.chrome as any).webNavigation,
    onCompleted,
  };
  (globalThis.chrome as any).alarms = {
    onAlarm,
    create: alarmsCreate,
    clear: vi.fn(async () => true),
    getAll: vi.fn(async () => []),
    get: vi.fn(async () => undefined),
  };
  (globalThis.chrome as any).runtime.lastError = undefined;

  return { onCommand, onClicked, onCompleted, onAlarm, alarmsCreate, menuCreate };
}

function createTestFlow(id: string): FlowV3 {
  return {
    schemaVersion: 3,
    id,
    name: 'Test Flow',
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    entryNodeId: 'node-1',
    nodes: [{ id: 'node-1', kind: 'noop', config: {} }],
    edges: [],
  };
}

// ==================== Test suite ====================

describe('V3 early trigger buffer (cold SW startup)', () => {
  let time: number;
  let runIdCounter: number;
  let triggersList: TriggerSpec[];
  let flowsMap: Map<string, FlowV3>;
  let runsMap: Map<string, RunRecordV3>;
  let queueMap: Map<string, RunQueueItem>;
  let storage: Pick<StoragePort, 'triggers' | 'flows' | 'runs' | 'queue'>;
  let events: Pick<EventsBus, 'append'>;
  let scheduler: Pick<RunScheduler, 'kick'>;
  let chromeMocks: ChromeMocks;

  function createManager(disableTrigger: ReturnType<typeof vi.fn>) {
    return createTriggerManager({
      storage,
      events,
      scheduler,
      handlerFactories: {
        command: createCommandTriggerHandlerFactory({ logger: createSilentLogger() }),
        url: createUrlTriggerHandlerFactory({ logger: createSilentLogger() }),
        contextMenu: createContextMenuTriggerHandlerFactory({ logger: createSilentLogger() }),
        once: createOnceTriggerHandlerFactory({
          logger: createSilentLogger(),
          disableTrigger: disableTrigger as any,
        }),
        cron: createCronTriggerHandlerFactory({
          logger: createSilentLogger(),
          now: () => time,
          computeNextFireAtMs: () => time + 60_000,
        }),
      },
      now: () => time,
      generateRunId: () => `run-${++runIdCounter}`,
      logger: createSilentLogger(),
    });
  }

  function savedTriggerIds(): string[] {
    return (storage.runs.save as ReturnType<typeof vi.fn>).mock.calls.map(
      (call) => (call[0] as RunRecordV3).trigger?.triggerId ?? '',
    );
  }

  beforeEach(() => {
    resetEarlyTriggerBufferForTest();
    vi.useRealTimers();
    time = 1_700_000_000_000;
    runIdCounter = 0;
    triggersList = [
      {
        id: 't-cmd',
        kind: 'command',
        enabled: true,
        flowId: 'flow-1',
        commandKey: 'cmd-1',
      } as TriggerSpec,
      {
        id: 't-menu',
        kind: 'contextMenu',
        enabled: true,
        flowId: 'flow-1',
        title: 'Run',
        contexts: ['page'],
      } as TriggerSpec,
      {
        id: 't-url',
        kind: 'url',
        enabled: true,
        flowId: 'flow-1',
        match: [{ kind: 'url', value: 'https://example.com/page' }],
      } as TriggerSpec,
      {
        id: 't-once',
        kind: 'once',
        enabled: true,
        flowId: 'flow-1',
        whenMs: time,
      } as TriggerSpec,
      {
        id: 't-cron',
        kind: 'cron',
        enabled: true,
        flowId: 'flow-1',
        cron: '* * * * *',
      } as TriggerSpec,
    ];

    flowsMap = new Map([['flow-1', createTestFlow('flow-1')]]);
    runsMap = new Map();
    queueMap = new Map();

    storage = {
      triggers: {
        list: vi.fn(async () => triggersList),
        get: vi.fn(async (id: string) => triggersList.find((t) => t.id === id) ?? null),
        save: vi.fn(async (spec: TriggerSpec) => {
          const idx = triggersList.findIndex((t) => t.id === spec.id);
          if (idx >= 0) triggersList[idx] = spec;
          else triggersList.push(spec);
        }),
        delete: vi.fn(async (id: string) => {
          triggersList = triggersList.filter((t) => t.id !== id);
        }),
      },
      flows: {
        list: vi.fn(async () => Array.from(flowsMap.values())),
        get: vi.fn(async (id: string) => flowsMap.get(id) ?? null),
        save: vi.fn(async (flow: FlowV3) => {
          flowsMap.set(flow.id, flow);
        }),
        delete: vi.fn(async (id: string) => {
          flowsMap.delete(id);
        }),
      },
      runs: {
        list: vi.fn(async () => Array.from(runsMap.values())),
        get: vi.fn(async (id: string) => runsMap.get(id) ?? null),
        save: vi.fn(async (record: RunRecordV3) => {
          runsMap.set(record.id, record);
        }),
        patch: vi.fn(async (id: string, patch: Partial<RunRecordV3>) => {
          const existing = runsMap.get(id);
          if (existing) runsMap.set(id, { ...existing, ...patch });
        }),
      },
      queue: {
        enqueue: vi.fn(async (input) => {
          const item: RunQueueItem = {
            ...input,
            priority: input.priority ?? 0,
            maxAttempts: input.maxAttempts ?? 1,
            status: 'queued',
            createdAt: time,
            updatedAt: time,
            attempt: 0,
          };
          queueMap.set(item.id, item);
          return item;
        }),
        list: vi.fn(async (status?: string) => {
          const items = Array.from(queueMap.values());
          return status ? items.filter((i) => i.status === status) : items;
        }),
      } as unknown as StoragePort['queue'],
    } as Pick<StoragePort, 'triggers' | 'flows' | 'runs' | 'queue'>;

    events = {
      append: vi.fn(
        async (event: RunEventInput): Promise<RunEvent> =>
          ({ ...event, ts: time, seq: 1 }) as RunEvent,
      ),
    };
    scheduler = { kick: vi.fn(async () => {}) };

    chromeMocks = installChromeMocks();
  });

  it('registers chrome listeners synchronously at init', () => {
    initEarlyTriggerBuffer({ logger: createSilentLogger(), now: () => time });

    expect(chromeMocks.onCommand.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMocks.onClicked.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMocks.onCompleted.addListener).toHaveBeenCalledTimes(1);
    expect(chromeMocks.onAlarm.addListener).toHaveBeenCalledTimes(1);
  });

  it('buffers navigation/context-menu/command/alarm events and drains them in order', async () => {
    const buffer = initEarlyTriggerBuffer({ logger: createSilentLogger(), now: () => time });
    const disableTrigger = vi.fn(async () => {});

    // Emitted before TriggerManager exists / before specs are installed.
    chromeMocks.onCommand.emit('cmd-1', { id: 7, url: 'https://example.com/a' });
    chromeMocks.onClicked.emit(
      { menuItemId: 'rr_v3_t-menu', pageUrl: 'https://example.com/menu' },
      { id: 7, url: 'https://example.com/menu' },
    );
    chromeMocks.onCompleted.emit({ tabId: 8, frameId: 0, url: 'https://example.com/page' });
    chromeMocks.onAlarm.emit({ name: 'rr_v3_once_t-once' });
    chromeMocks.onAlarm.emit({ name: 'rr_v3_cron_t-cron' });
    // Filtered: subframe navigation, unrelated menu id, unrelated alarm.
    chromeMocks.onCompleted.emit({ tabId: 8, frameId: 2, url: 'https://example.com/frame' });
    chromeMocks.onClicked.emit({ menuItemId: 'other-menu' });
    chromeMocks.onAlarm.emit({ name: 'unrelated' });

    expect(buffer.size()).toBe(5);

    const manager = createManager(disableTrigger);
    await manager.start();
    expect(manager.getState().started).toBe(true);

    const replayed = await buffer.handoff((event) => manager.dispatchEvent(event));
    expect(replayed).toBe(5);
    expect(buffer.mode).toBe('stopped');

    await vi.waitFor(() => {
      expect(storage.runs.save).toHaveBeenCalledTimes(5);
    });

    expect(savedTriggerIds()).toEqual(['t-cmd', 't-menu', 't-url', 't-once', 't-cron']);

    // One-shot semantics: the buffered once alarm disables its trigger.
    await vi.waitFor(() => {
      expect(disableTrigger).toHaveBeenCalledWith('t-once');
    });
  });

  it('dedupes a live event that is also replayed from the buffer', async () => {
    const buffer = initEarlyTriggerBuffer({ logger: createSilentLogger(), now: () => time });
    const disableTrigger = vi.fn(async () => {});
    const manager = createManager(disableTrigger);
    await manager.start();

    // Event arrives after the live listener is installed but before handoff:
    // the handler fires it live and the buffer also captures it.
    chromeMocks.onCommand.emit('cmd-1', { id: 7, url: 'https://example.com/a' });
    await vi.waitFor(() => {
      expect(storage.runs.save).toHaveBeenCalledTimes(1);
    });
    expect(buffer.size()).toBe(1);

    await buffer.handoff((event) => manager.dispatchEvent(event));

    // Same triggerId + eventKey within dedupeMs -> still only one run.
    await Promise.resolve();
    expect(storage.runs.save).toHaveBeenCalledTimes(1);
  });

  it('does not replay events emitted after handoff (handler owns the live path)', async () => {
    const buffer = initEarlyTriggerBuffer({ logger: createSilentLogger(), now: () => time });
    const disableTrigger = vi.fn(async () => {});
    const manager = createManager(disableTrigger);
    await manager.start();

    await buffer.handoff((event) => manager.dispatchEvent(event));

    chromeMocks.onCommand.emit('cmd-1', { id: 7, url: 'https://example.com/a' });
    await vi.waitFor(() => {
      expect(storage.runs.save).toHaveBeenCalledTimes(1);
    });
    expect(buffer.size()).toBe(0);
  });
});
