/**
 * @fileoverview Recording reliability tests (MV3 service-worker restart).
 *
 * Covers:
 * - debounced checkpoint persistence keyed by recording sessionId
 * - session-manager checkpoint snapshots (steps + variables)
 * - recovery on restart: resume, finalize, ghost cleanup, save failure
 * - stop arriving while restart hydration is in flight (no step loss)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Flow, Step } from '@/entrypoints/background/record-replay/types';

import {
  CHECKPOINT_DEBOUNCE_MS,
  clearRecordingCheckpoint,
  clearRecordingPointer,
  flushRecordingCheckpoint,
  queueRecordingCheckpoint,
  readRecordingCheckpoint,
  readRecordingPointer,
  writeRecordingCheckpointNow,
  writeRecordingPointer,
  cancelPendingCheckpoint,
  getRecordingCheckpointPersistenceStatus,
  type RecordingCheckpoint,
} from '@/entrypoints/background/record-replay/recording/checkpoint';
import { RecordingSessionManager } from '@/entrypoints/background/record-replay/recording/session-manager';
import { recoverRecordingState } from '@/entrypoints/background/record-replay/recording/recovery';
import { RecorderManager } from '@/entrypoints/background/record-replay/recording/recorder-manager';
import { recordingSession } from '@/entrypoints/background/record-replay/recording/session-manager';
import { getFlow } from '@/entrypoints/background/record-replay/flow-store';

// ==================== Mocks / helpers ====================

type StorageData = Map<string, unknown>;

function installSessionStorage(): StorageData {
  const data: StorageData = new Map();
  const get = vi.fn(async (keys?: string | string[] | null) => {
    const result: Record<string, unknown> = {};
    if (keys === null || keys === undefined) {
      for (const [k, v] of data) result[k] = v;
      return result;
    }
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) {
      if (data.has(key)) result[key] = data.get(key);
    }
    return result;
  });
  const set = vi.fn(async (items: Record<string, unknown>) => {
    for (const [k, v] of Object.entries(items)) data.set(k, v);
  });
  const remove = vi.fn(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) data.delete(key);
  });

  (globalThis.chrome as any).storage.session = { get, set, remove };
  // Ensure a clean, promise-based local area: `restoreMocks` resets the setup
  // mock implementation between tests and flow-store's migration reads it.
  (globalThis.chrome as any).storage.local = {
    get: vi.fn(async () => ({})),
    set: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  };
  return data;
}

function silentLogger(): Pick<Console, 'debug' | 'info' | 'warn' | 'error'> {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

function createFlow(id = 'flow-restart'): Flow {
  return {
    id,
    name: 'Restart Flow',
    version: 1,
    nodes: [
      { id: 'n1', type: 'navigate' as never, config: { url: 'https://example.com/a' } },
      { id: 'n2', type: 'click' as never, config: { selector: '#go' } },
    ],
    edges: [{ id: 'e1', from: 'n1', to: 'n2', label: 'default' }],
    variables: [],
    meta: {
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z',
      recordingPlaceholder: true,
      recordingSessionId: 'sess-restart',
    },
  } as Flow;
}

function createCheckpoint(
  flow: Flow,
  overrides: Partial<RecordingCheckpoint> = {},
): RecordingCheckpoint {
  return {
    version: 1,
    sessionId: 'sess-restart',
    status: 'recording',
    originTabId: 1,
    activeTabs: [1],
    flow,
    updatedAt: '2026-01-01T00:00:02.000Z',
    ...overrides,
  };
}

function createStep(id: string): Step {
  return { id, type: 'click' as never, selector: '#go' } as Step;
}

// ==================== Checkpoint persistence ====================

describe('recording checkpoint persistence', () => {
  let data: StorageData;

  beforeEach(() => {
    cancelPendingCheckpoint();
    vi.useFakeTimers();
    data = installSessionStorage();
  });

  afterEach(async () => {
    cancelPendingCheckpoint();
    vi.useRealTimers();
  });

  it('debounces checkpoint writes and persists by sessionId', async () => {
    const flow = createFlow();
    const checkpoint = createCheckpoint(flow);

    queueRecordingCheckpoint(checkpoint);
    expect(data.has('rr_recording_state')).toBe(false);

    // Still inside the debounce window.
    await vi.advanceTimersByTimeAsync(CHECKPOINT_DEBOUNCE_MS - 1);
    expect(data.has('rr_recording_state')).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await flushRecordingCheckpoint();

    const stored = data.get('rr_recording_state') as RecordingCheckpoint;
    expect(stored).toBeTruthy();
    expect(stored.sessionId).toBe('sess-restart');
    expect(stored.flow.nodes).toHaveLength(2);
  });

  it('flushes immediately and can be read back / cleared', async () => {
    const checkpoint = createCheckpoint(createFlow());
    await writeRecordingCheckpointNow(checkpoint);

    const read = await readRecordingCheckpoint();
    expect(read?.sessionId).toBe('sess-restart');
    expect(read?.status).toBe('recording');

    await clearRecordingCheckpoint();
    expect(await readRecordingCheckpoint()).toBeNull();
  });

  it('persists and clears the start pointer', async () => {
    await writeRecordingPointer({
      sessionId: 'sess-restart',
      flowId: 'flow-restart',
      originTabId: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    const pointer = await readRecordingPointer();
    expect(pointer?.sessionId).toBe('sess-restart');

    await clearRecordingPointer();
    expect(await readRecordingPointer()).toBeNull();
  });

  it('falls back to chrome.storage.local when the session quota is exceeded', async () => {
    const localData = new Map<string, unknown>();
    const sessionSet = (globalThis.chrome as any).storage.session.set as ReturnType<typeof vi.fn>;
    sessionSet.mockRejectedValueOnce(new Error('QUOTA_BYTES quota exceeded'));
    (globalThis.chrome as any).storage.local = {
      get: vi.fn(async (keys: string | string[]) => {
        const result: Record<string, unknown> = {};
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (localData.has(key)) result[key] = localData.get(key);
        }
        return result;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) localData.set(k, v);
      }),
      remove: vi.fn(async () => undefined),
    };

    const checkpoint = createCheckpoint(createFlow());
    await writeRecordingCheckpointNow(checkpoint);

    // Session write was rejected, so nothing landed there; local has the data.
    expect(data.has('rr_recording_state')).toBe(false);
    expect(localData.get('rr_recording_state')).toBeTruthy();
    expect(getRecordingCheckpointPersistenceStatus()).toMatchObject({
      area: 'local',
      pendingMemory: false,
    });

    // Reads transparently use the fallback area.
    const read = await readRecordingCheckpoint();
    expect(read?.sessionId).toBe('sess-restart');
    expect(read?.flow.nodes).toHaveLength(2);
  });

  it('retains an unwritable checkpoint in memory and reports the degradation', async () => {
    (globalThis.chrome as any).storage.session.set.mockRejectedValue(new Error('session down'));
    (globalThis.chrome as any).storage.local.set.mockRejectedValue(new Error('local quota'));

    const checkpoint = createCheckpoint(createFlow());
    // Must not throw: checkpoint producers are fire-and-forget.
    await writeRecordingCheckpointNow(checkpoint);

    const degraded = getRecordingCheckpointPersistenceStatus();
    expect(degraded.area).toBe('memory');
    expect(degraded.pendingMemory).toBe(true);
    expect(degraded.lastError).toMatch(/local quota/);
    expect(data.has('rr_recording_state')).toBe(false);

    // A later flush retries the in-memory snapshot once storage recovers.
    (globalThis.chrome as any).storage.session.set.mockImplementation(
      async (items: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(items)) data.set(k, v);
      },
    );
    await flushRecordingCheckpoint();

    expect(data.has('rr_recording_state')).toBe(true);
    expect(getRecordingCheckpointPersistenceStatus()).toMatchObject({
      area: 'session',
      pendingMemory: false,
    });
  });
});

// ==================== Session snapshots ====================

describe('RecordingSessionManager checkpoint snapshots', () => {
  let data: StorageData;

  beforeEach(async () => {
    cancelPendingCheckpoint();
    vi.useFakeTimers();
    data = installSessionStorage();
  });

  afterEach(async () => {
    cancelPendingCheckpoint();
    vi.useRealTimers();
  });

  it('checkpoints steps and variables after appendSteps/appendVariables', async () => {
    const manager = new RecordingSessionManager();
    const flow: Flow = {
      id: 'flow-session',
      name: 'Session Flow',
      version: 1,
      nodes: [],
      edges: [],
      variables: [],
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    };

    await manager.startSession(flow, 3);
    manager.appendSteps([createStep('s1'), createStep('s2')]);
    manager.appendVariables([{ key: 'token', sensitive: true }]);

    await vi.advanceTimersByTimeAsync(CHECKPOINT_DEBOUNCE_MS);

    const stored = data.get('rr_recording_state') as RecordingCheckpoint;
    expect(stored.sessionId).toBe(manager.getSession().sessionId);
    expect(stored.status).toBe('recording');
    expect(stored.activeTabs).toContain(3);
    expect(stored.flow.nodes).toHaveLength(2);
    expect(stored.flow.variables).toEqual([{ key: 'token', sensitive: true }]);

    // Pause status is checkpointed too.
    manager.pause();
    await flushRecordingCheckpoint();
    expect((data.get('rr_recording_state') as RecordingCheckpoint).status).toBe('paused');
  });
});

// ==================== Recovery ====================

describe('recording recovery across service-worker restart', () => {
  function recoveryDeps(
    session: RecordingSessionManager,
    checkpoint: RecordingCheckpoint | null,
    overrides: Record<string, unknown> = {},
  ) {
    const release = vi.fn();
    return {
      session,
      logger: silentLogger(),
      now: () => 1_700_000_000_000,
      readCheckpoint: vi.fn(async () => checkpoint),
      readPointer: vi.fn(async () => ({
        sessionId: checkpoint?.sessionId ?? 'sess-restart',
        flowId: checkpoint?.flow.id ?? 'flow-restart',
        originTabId: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
      })),
      tabExists: vi.fn(async () => true),
      ensureRecorderInjected: vi.fn(async () => {}),
      broadcastControlToTab: vi.fn(async () => {}),
      acquireKeepalive: vi.fn(() => release),
      writeCheckpointNow: vi.fn(async () => {}),
      writePointer: vi.fn(async () => {}),
      clearCheckpoint: vi.fn(async () => {}),
      clearPointer: vi.fn(async () => {}),
      saveFlow: vi.fn(async () => {}),
      getFlow: vi.fn(async () => undefined),
      deleteFlow: vi.fn(async () => {}),
      release,
      ...overrides,
    } as any;
  }

  it('resumes with the same sessionId and all captured steps', async () => {
    const checkpoint = createCheckpoint(createFlow());
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, checkpoint);

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('resumed');
    expect(result.stepCount).toBe(2);
    expect(result.keepaliveRelease).toBe(deps.release);
    expect(deps.acquireKeepalive).toHaveBeenCalledTimes(1);
    expect(session.getStatus()).toBe('recording');
    expect(session.getSession().sessionId).toBe('sess-restart');
    expect(session.getFlow()?.nodes).toHaveLength(2);
    expect(deps.broadcastControlToTab).toHaveBeenCalledWith(
      1,
      'start',
      expect.objectContaining({ sessionId: 'sess-restart', id: 'flow-restart' }),
    );
    expect(deps.saveFlow).not.toHaveBeenCalled();
  });

  it('restores paused sessions as paused', async () => {
    const checkpoint = createCheckpoint(createFlow(), { status: 'paused' });
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, checkpoint);

    await recoverRecordingState(deps);

    expect(session.getStatus()).toBe('paused');
    expect(deps.broadcastControlToTab).toHaveBeenCalledWith(1, 'pause', expect.anything());
  });

  it('finalizes (saving all steps) when no recording tab survives', async () => {
    const flow = createFlow();
    const checkpoint = createCheckpoint(flow);
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, checkpoint, {
      tabExists: vi.fn(async () => false),
    });

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('finalized');
    expect(result.stepCount).toBe(2);
    expect(deps.saveFlow).toHaveBeenCalledTimes(1);
    expect(deps.saveFlow.mock.calls[0][0].nodes).toHaveLength(2);
    expect(deps.saveFlow.mock.calls[0][0].meta.recordingPlaceholder).toBeUndefined();
    expect(deps.clearCheckpoint).toHaveBeenCalledTimes(1);
    expect(deps.clearPointer).toHaveBeenCalledTimes(1);
    expect(deps.acquireKeepalive).not.toHaveBeenCalled();
  });

  it('finalizes a stop-in-progress checkpoint without consulting tabs', async () => {
    // This is what stop() flushes before saving. If the worker dies here, the
    // next startup must save the flow rather than discard it.
    const checkpoint = createCheckpoint(createFlow(), { status: 'stopping' });
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, checkpoint);

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('finalized');
    expect(deps.tabExists).not.toHaveBeenCalled();
    expect(deps.saveFlow).toHaveBeenCalledTimes(1);
  });

  it('keeps the checkpoint when final save fails (so a later startup can retry)', async () => {
    const checkpoint = createCheckpoint(createFlow());
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, checkpoint, {
      tabExists: vi.fn(async () => false),
      saveFlow: vi.fn(async () => {
        throw new Error('IndexedDB unavailable');
      }),
    });

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('finalized');
    expect(result.error).toContain('IndexedDB unavailable');
    expect(deps.clearCheckpoint).not.toHaveBeenCalled();
    expect(deps.clearPointer).not.toHaveBeenCalled();
  });

  it('removes a ghost placeholder flow when no checkpoint survived', async () => {
    const ghost = createFlow('flow-ghost');
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, null, {
      getFlow: vi.fn(async () => ghost),
      readPointer: vi.fn(async () => ({
        sessionId: 'sess-restart',
        flowId: 'flow-ghost',
        originTabId: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
      })),
    });

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('ghost-cleaned');
    expect(deps.deleteFlow).toHaveBeenCalledWith('flow-ghost');
    expect(deps.clearCheckpoint).toHaveBeenCalledTimes(1);
    expect(deps.clearPointer).toHaveBeenCalledTimes(1);
  });

  it('cleans a zero-step checkpoint instead of resurrecting an empty flow', async () => {
    const emptyFlow = createFlow('flow-empty');
    emptyFlow.nodes = [];
    emptyFlow.edges = [];
    const session = new RecordingSessionManager();
    const deps = recoveryDeps(session, createCheckpoint(emptyFlow));

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('ghost-cleaned');
    expect(deps.saveFlow).not.toHaveBeenCalled();
    expect(deps.deleteFlow).toHaveBeenCalledWith('flow-empty');
  });

  it('never clobbers a live in-memory session', async () => {
    const session = new RecordingSessionManager();
    await session.startSession(createFlow(), 1);
    const deps = recoveryDeps(session, createCheckpoint(createFlow()));

    const result = await recoverRecordingState(deps);

    expect(result.action).toBe('skipped');
    expect(deps.readCheckpoint).not.toHaveBeenCalled();
  });
});

// ==================== Stop during restart ====================

describe('stop during restart hydration', () => {
  beforeEach(() => {
    installSessionStorage();
    (globalThis.chrome as any).tabs.get = vi.fn(async (tabId: number) => ({ id: tabId }));
    (globalThis.chrome as any).tabs.sendMessage = vi.fn(async () => ({
      ack: true,
      status: 'pong',
      stats: { ack: true, steps: 0, variables: 0 },
    }));
    (globalThis.chrome as any).webNavigation.getAllFrames = vi.fn(async () => [{ frameId: 0 }]);
  });

  afterEach(async () => {
    (RecorderManager as any).hydrationPromise = null;
    cancelPendingCheckpoint();
    await clearRecordingCheckpoint().catch(() => undefined);
    await clearRecordingPointer().catch(() => undefined);
    // Ensure the singleton is idle for later tests.
    if (recordingSession.getStatus() !== 'idle') {
      await recordingSession.stopSession().catch(() => undefined);
    }
  });

  it('waits for in-flight hydration before stopping, preserving resumed steps', async () => {
    const flow = createFlow('flow-stop-restart');
    flow.meta = {
      ...(flow.meta as NonNullable<Flow['meta']>),
      recordingPlaceholder: true,
      recordingSessionId: 'sess-stop',
    };
    flow.nodes = [
      { id: 'n1', type: 'navigate' as never, config: { url: 'https://example.com/a' } },
      { id: 'n2', type: 'click' as never, config: { selector: '#go' } },
    ];
    flow.edges = [{ id: 'e1', from: 'n1', to: 'n2', label: 'default' }];

    recordingSession.restoreSession({
      sessionId: 'sess-stop',
      status: 'recording',
      originTabId: 1,
      activeTabs: [1],
      flow,
    });

    // Simulate a stop request arriving while startup hydration is still
    // awaiting chrome/storage work.
    let releaseHydration!: () => void;
    const hydrationGate = new Promise<void>((resolve) => {
      releaseHydration = resolve;
    });
    (RecorderManager as any).hydrationPromise = hydrationGate;

    let settled = false;
    const stopPromise = RecorderManager.stop().then((res) => {
      settled = true;
      return res;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    releaseHydration();
    const result = await stopPromise;

    expect(result.success).toBe(true);
    expect(result.flow?.nodes).toHaveLength(2);

    const stored = await getFlow('flow-stop-restart');
    expect(stored?.nodes).toHaveLength(2);
    expect(stored?.meta?.recordingPlaceholder).toBeUndefined();
    expect(await readRecordingCheckpoint()).toBeNull();
  });
});
