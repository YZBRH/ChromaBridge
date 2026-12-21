/**
 * @fileoverview Recording recovery across service-worker restarts.
 *
 * Called on every background startup. Reads the checkpoint written by the
 * recording manager and either:
 * - resumes an active recording session (same sessionId, so content-script
 *   messages still authenticate), or
 * - finalizes it (e.g. the worker died during stop, or its tabs are gone),
 *   persisting every captured step, or
 * - removes a placeholder flow whose steps never survived (ghost flow).
 *
 * The actual chrome/storage interactions are injectable so the restart paths
 * can be exercised in unit tests without a service worker.
 */

import type { Flow } from '../types';
import { deleteFlow, getFlow, saveFlow } from '../flow-store';
import type { RecordingSessionManager } from './session-manager';
import {
  clearRecordingCheckpoint,
  clearRecordingPointer,
  readRecordingCheckpoint,
  readRecordingPointer,
  writeRecordingCheckpointNow,
  writeRecordingPointer,
  type RecordingCheckpoint,
  type RecordingPointer,
} from './checkpoint';
import { broadcastControlToTab, ensureRecorderInjected, REC_CMD } from './content-injection';

type Logger = Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;

export type RecordingRecoveryAction =
  'none' | 'skipped' | 'resumed' | 'finalized' | 'ghost-cleaned';

export interface RecordingRecoveryResult {
  action: RecordingRecoveryAction;
  sessionId?: string;
  flow?: Flow;
  stepCount?: number;
  /** Release function for the keepalive acquired while resuming. */
  keepaliveRelease?: () => void;
  error?: string;
}

export interface RecordingRecoveryDeps {
  session: RecordingSessionManager;
  logger?: Logger;
  now?: () => number;
  tabExists?: (tabId: number) => Promise<boolean>;
  ensureRecorderInjected?: (tabId: number) => Promise<void>;
  broadcastControlToTab?: (tabId: number, cmd: string, meta?: unknown) => Promise<void>;
  acquireKeepalive?: (tag: string) => () => void;
  readCheckpoint?: () => Promise<RecordingCheckpoint | null>;
  readPointer?: () => Promise<RecordingPointer | null>;
  clearCheckpoint?: () => Promise<void>;
  clearPointer?: () => Promise<void>;
  writeCheckpointNow?: (checkpoint: RecordingCheckpoint) => Promise<void>;
  writePointer?: (pointer: RecordingPointer) => Promise<void>;
  saveFlow?: (flow: Flow) => Promise<void>;
  getFlow?: (flowId: string) => Promise<Flow | undefined>;
  deleteFlow?: (flowId: string) => Promise<void>;
}

function defaultTabExists(tabId: number): Promise<boolean> {
  try {
    return chrome.tabs.get(tabId).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

async function defaultEnsureRecorderInjected(tabId: number): Promise<void> {
  return ensureRecorderInjected(tabId);
}

async function defaultBroadcastControlToTab(
  tabId: number,
  cmd: string,
  meta?: unknown,
): Promise<void> {
  return broadcastControlToTab(tabId, cmd as never, meta);
}

/**
 * Count the meaningful steps/nodes in a flow. During recording the DAG nodes
 * are the source of truth; legacy `steps` is only a fallback.
 */
export function countFlowSteps(flow: Flow | null | undefined): number {
  if (!flow) return 0;
  if (Array.isArray(flow.nodes) && flow.nodes.length > 0) return flow.nodes.length;
  if (Array.isArray(flow.steps) && flow.steps.length > 0) return flow.steps.length;
  return 0;
}

function isPlaceholderFlow(flow: Flow | undefined | null): boolean {
  return !!flow && flow.meta?.recordingPlaceholder === true;
}

function finalizeFlowMeta(flow: Flow, now: number): void {
  const updatedAt = new Date(now).toISOString();
  try {
    if (!flow.meta) {
      flow.meta = { createdAt: updatedAt, updatedAt };
    } else {
      flow.meta.updatedAt = updatedAt;
      delete flow.meta.recordingPlaceholder;
      delete flow.meta.recordingSessionId;
    }
  } catch {
    // ignore meta mutation errors
  }
}

async function cleanupGhostTrackedFlow(
  deps: Required<
    Pick<
      RecordingRecoveryDeps,
      'readPointer' | 'clearPointer' | 'clearCheckpoint' | 'getFlow' | 'deleteFlow' | 'logger'
    >
  >,
  pointer: RecordingPointer | null,
  checkpoint: RecordingCheckpoint | null,
): Promise<void> {
  const flowId = checkpoint?.flow?.id ?? pointer?.flowId;
  if (flowId) {
    try {
      const stored = checkpoint?.flow ?? (await deps.getFlow(flowId));
      if (isPlaceholderFlow(stored)) {
        await deps.deleteFlow(flowId);
        deps.logger.info(`[RecordingRecovery] Removed ghost placeholder flow "${flowId}"`);
      }
    } catch (e) {
      deps.logger.warn('[RecordingRecovery] Ghost cleanup failed:', e);
    }
  }
  await deps.clearCheckpoint();
  await deps.clearPointer();
}

/**
 * Inspect persisted recording state and resume/finalize it.
 */
export async function recoverRecordingState(
  input: RecordingRecoveryDeps,
): Promise<RecordingRecoveryResult> {
  const logger = input.logger ?? console;
  const now = input.now ?? (() => Date.now());
  const session = input.session;

  // Never clobber a live in-memory session.
  if (session.getStatus() !== 'idle') {
    return { action: 'skipped' };
  }

  const deps = {
    readCheckpoint: input.readCheckpoint ?? readRecordingCheckpoint,
    readPointer: input.readPointer ?? readRecordingPointer,
    clearCheckpoint: input.clearCheckpoint ?? clearRecordingCheckpoint,
    clearPointer: input.clearPointer ?? clearRecordingPointer,
    writeCheckpointNow: input.writeCheckpointNow ?? writeRecordingCheckpointNow,
    writePointer: input.writePointer ?? writeRecordingPointer,
    saveFlow: input.saveFlow ?? saveFlow,
    getFlow: input.getFlow ?? getFlow,
    deleteFlow: input.deleteFlow ?? deleteFlow,
    tabExists: input.tabExists ?? defaultTabExists,
    ensureRecorderInjected: input.ensureRecorderInjected ?? defaultEnsureRecorderInjected,
    broadcastControlToTab: input.broadcastControlToTab ?? defaultBroadcastControlToTab,
    acquireKeepalive: input.acquireKeepalive,
    logger,
  };

  let pointer: RecordingPointer | null = null;
  let checkpoint: RecordingCheckpoint | null = null;
  try {
    pointer = await deps.readPointer();
    checkpoint = await deps.readCheckpoint();
  } catch (e) {
    logger.warn('[RecordingRecovery] Failed to read persisted recording state:', e);
    return { action: 'none', error: e instanceof Error ? e.message : String(e) };
  }

  if (!checkpoint) {
    if (pointer) {
      await cleanupGhostTrackedFlow(deps, pointer, null);
      return { action: 'ghost-cleaned', sessionId: pointer.sessionId };
    }
    return { action: 'none' };
  }

  const stepCount = countFlowSteps(checkpoint.flow);
  const ownedByPointer = !pointer || pointer.sessionId === checkpoint.sessionId;

  // No captured steps survived (or the checkpoint is stale/mismatched with an
  // unrelated pointer): do not resurrect a ghost one-step flow.
  if (stepCount === 0) {
    await cleanupGhostTrackedFlow(deps, pointer, checkpoint);
    return { action: 'ghost-cleaned', sessionId: checkpoint.sessionId };
  }

  if (!ownedByPointer && pointer) {
    // Prefer the checkpoint (it contains steps); refresh the pointer to match.
    try {
      await deps.writePointer({
        sessionId: checkpoint.sessionId,
        flowId: checkpoint.flow.id,
        originTabId: checkpoint.originTabId,
        startedAt: checkpoint.updatedAt,
      });
    } catch {
      // best-effort
    }
  }

  // Stop was already in progress when the worker died: finalize the flow.
  if (checkpoint.status === 'stopping') {
    return await finalizeCheckpoint(checkpoint, deps, now());
  }

  // Resume only if at least one tab that participated still exists.
  const liveTabs: number[] = [];
  for (const tabId of checkpoint.activeTabs) {
    try {
      if (await deps.tabExists(tabId)) liveTabs.push(tabId);
    } catch {
      // ignore per-tab lookup failure
    }
  }

  if (liveTabs.length === 0) {
    logger.info(
      `[RecordingRecovery] No recording tabs survive for session "${checkpoint.sessionId}"; finalizing`,
    );
    return await finalizeCheckpoint(checkpoint, deps, now());
  }

  // Restore the exact session id so recorder content scripts keep matching.
  session.restoreSession({
    sessionId: checkpoint.sessionId,
    status: checkpoint.status,
    originTabId: checkpoint.originTabId,
    activeTabs: liveTabs,
    flow: checkpoint.flow,
  });

  let keepaliveRelease: (() => void) | undefined;
  if (deps.acquireKeepalive) {
    try {
      keepaliveRelease = deps.acquireKeepalive('record-replay:recording');
    } catch (e) {
      logger.warn('[RecordingRecovery] Failed to re-acquire keepalive:', e);
    }
  }

  // Persist the pruned tab set immediately so a second restart is consistent.
  try {
    await deps.writeCheckpointNow({
      ...checkpoint,
      activeTabs: liveTabs,
      updatedAt: new Date(now()).toISOString(),
      flow: checkpoint.flow,
    });
  } catch {
    // best-effort
  }

  const startMeta = {
    id: checkpoint.flow.id,
    name: checkpoint.flow.name,
    description: checkpoint.flow.description,
    sessionId: checkpoint.sessionId,
  };

  for (const tabId of liveTabs) {
    try {
      await deps.ensureRecorderInjected(tabId);
    } catch {
      // recorder injection is best-effort; steps may still arrive from an
      // already-injected content script
    }
    try {
      await deps.broadcastControlToTab(
        tabId,
        checkpoint.status === 'paused' ? REC_CMD.PAUSE : REC_CMD.START,
        startMeta,
      );
    } catch {
      // best-effort
    }
  }

  logger.info(
    `[RecordingRecovery] Resumed recording session "${checkpoint.sessionId}" with ${stepCount} step(s) across ${liveTabs.length} tab(s)`,
  );

  return {
    action: 'resumed',
    sessionId: checkpoint.sessionId,
    flow: checkpoint.flow,
    stepCount,
    keepaliveRelease,
  };
}

async function finalizeCheckpoint(
  checkpoint: RecordingCheckpoint,
  deps: {
    saveFlow: (flow: Flow) => Promise<void>;
    clearCheckpoint: () => Promise<void>;
    clearPointer: () => Promise<void>;
    deleteFlow: (flowId: string) => Promise<void>;
    logger: Logger;
  },
  now: number,
): Promise<RecordingRecoveryResult> {
  const flow = checkpoint.flow;
  const stepCount = countFlowSteps(flow);

  if (stepCount === 0) {
    try {
      if (isPlaceholderFlow(flow)) await deps.deleteFlow(flow.id);
    } catch (e) {
      deps.logger.warn('[RecordingRecovery] Failed to delete ghost flow:', e);
    }
    await deps.clearCheckpoint();
    await deps.clearPointer();
    return { action: 'ghost-cleaned', sessionId: checkpoint.sessionId };
  }

  finalizeFlowMeta(flow, now);
  try {
    await deps.saveFlow(flow);
  } catch (e) {
    // Keep the checkpoint: the next startup can retry instead of losing steps.
    const message = e instanceof Error ? e.message : String(e);
    deps.logger.error('[RecordingRecovery] Failed to finalize recorded flow:', e);
    return {
      action: 'finalized',
      sessionId: checkpoint.sessionId,
      flow,
      stepCount,
      error: message,
    };
  }

  await deps.clearCheckpoint();
  await deps.clearPointer();
  deps.logger.info(
    `[RecordingRecovery] Finalized recording session "${checkpoint.sessionId}" with ${stepCount} step(s)`,
  );
  return { action: 'finalized', sessionId: checkpoint.sessionId, flow, stepCount };
}
