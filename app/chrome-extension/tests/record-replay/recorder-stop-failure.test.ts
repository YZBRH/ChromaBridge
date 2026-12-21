/**
 * @fileoverview Recorder stop persistence failure path.
 *
 * Verifies that a save failure after the stop barrier still returns the captured
 * flow to the caller and leaves the checkpoint in place so the next startup can
 * finalize it (no recording is lost).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Flow } from '@/entrypoints/background/record-replay/types';

const flowStoreMocks = vi.hoisted(() => ({
  saveFlow: vi.fn(async (_flow: unknown) => {}),
  getFlow: vi.fn(async (_id: string) => undefined as unknown),
  deleteFlow: vi.fn(async (_id: string) => {}),
}));

vi.mock('@/entrypoints/background/record-replay/flow-store', () => ({
  saveFlow: flowStoreMocks.saveFlow,
  getFlow: flowStoreMocks.getFlow,
  deleteFlow: flowStoreMocks.deleteFlow,
  listFlows: vi.fn(async () => []),
  listRuns: vi.fn(async () => []),
}));

import { RecorderManager } from '@/entrypoints/background/record-replay/recording/recorder-manager';
import { recordingSession } from '@/entrypoints/background/record-replay/recording/session-manager';
import {
  cancelPendingCheckpoint,
  clearRecordingCheckpoint,
  readRecordingCheckpoint,
} from '@/entrypoints/background/record-replay/recording/checkpoint';

function installSessionStorage(): void {
  const data = new Map<string, unknown>();
  (globalThis.chrome as any).storage.session = {
    get: vi.fn(async (keys: string | string[]) => {
      const result: Record<string, unknown> = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (data.has(key)) result[key] = data.get(key);
      }
      return result;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key);
    }),
  };
}

function createFlow(): Flow {
  return {
    id: 'flow-save-failure',
    name: 'Save Failure',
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
      recordingSessionId: 'sess-save-failure',
    },
  } as Flow;
}

describe('RecorderManager.stop save failure', () => {
  beforeEach(() => {
    installSessionStorage();
    (globalThis.chrome as any).tabs.get = vi.fn(async (tabId: number) => ({ id: tabId }));
    (globalThis.chrome as any).tabs.sendMessage = vi.fn(async () => ({
      ack: true,
      status: 'pong',
      stats: { ack: true, steps: 0, variables: 0 },
    }));
    (globalThis.chrome as any).webNavigation.getAllFrames = vi.fn(async () => [{ frameId: 0 }]);
    flowStoreMocks.saveFlow.mockReset();
    flowStoreMocks.saveFlow.mockResolvedValue(undefined);
    (RecorderManager as any).hydrationPromise = null;
  });

  afterEach(async () => {
    (RecorderManager as any).hydrationPromise = null;
    cancelPendingCheckpoint();
    await clearRecordingCheckpoint().catch(() => undefined);
    if (recordingSession.getStatus() !== 'idle') {
      await recordingSession.stopSession().catch(() => undefined);
    }
  });

  it('returns the captured flow and keeps the checkpoint when saving fails', async () => {
    const flow = createFlow();
    recordingSession.restoreSession({
      sessionId: 'sess-save-failure',
      status: 'recording',
      originTabId: 1,
      activeTabs: [1],
      flow,
    });

    flowStoreMocks.saveFlow.mockRejectedValueOnce(new Error('disk full'));

    const result = await RecorderManager.stop();

    expect(result.success).toBe(true);
    expect(result.saveError).toContain('disk full');
    expect(result.flow?.nodes).toHaveLength(2);

    // Checkpoint survives so a later startup can finalize without step loss.
    const checkpoint = await readRecordingCheckpoint();
    expect(checkpoint).not.toBeNull();
    expect(checkpoint?.status).toBe('stopping');
    expect(checkpoint?.flow.nodes).toHaveLength(2);
  });

  it('clears the checkpoint after a successful save', async () => {
    recordingSession.restoreSession({
      sessionId: 'sess-save-ok',
      status: 'recording',
      originTabId: 1,
      activeTabs: [1],
      flow: createFlow(),
    });

    const result = await RecorderManager.stop();

    expect(result.success).toBe(true);
    expect(result.saveError).toBeUndefined();
    expect(flowStoreMocks.saveFlow).toHaveBeenCalledTimes(1);
    expect(await readRecordingCheckpoint()).toBeNull();
  });
});
