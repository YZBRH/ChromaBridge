/**
 * @fileoverview Recording checkpoint persistence.
 *
 * MV3 service workers can be terminated at any time, which previously discarded
 * the in-memory recording session and left only the placeholder flow saved at
 * start (a ghost one-step flow). This module persists the live flow to
 * `chrome.storage.session` (falling back to `chrome.storage.local`) so a
 * restarted worker can resume or finalize the recording without losing steps.
 *
 * Design notes:
 * - Writes are debounced (<= 5s, default 1s) because appendSteps can be called
 *   for every captured interaction and for fill-step upserts.
 * - The checkpoint record carries the recording sessionId; hydration only
 *   accepts a checkpoint whose shape/version is understood.
 * - A small pointer is written immediately at start. It lets startup detect a
 *   placeholder flow that was persisted before the first debounced checkpoint
 *   (no steps survived) and clean it up instead of leaving a ghost flow.
 */

import { STORAGE_KEYS } from '@/common/constants';
import type { Flow } from '../types';

export const RECORDING_CHECKPOINT_VERSION = 1;

/** Debounce used for checkpoint writes triggered by appendSteps/appendVariables. */
export const CHECKPOINT_DEBOUNCE_MS = 1000;

/** Hard cap mandated by the reliability contract. */
export const CHECKPOINT_MAX_DEBOUNCE_MS = 5000;

/**
 * Bound every storage operation. A stalled storage API must not wedge the
 * debounced write chain (or a stop flush) forever.
 */
export const STORAGE_OP_TIMEOUT_MS = 2000;

export const RECORDING_POINTER_KEY = 'rr_recording_pointer';

export type RecordingCheckpointStatus = 'recording' | 'paused' | 'stopping';

/** Where the most recent checkpoint actually landed. */
export type RecordingCheckpointStorageArea = 'session' | 'local' | 'memory' | 'none';

export interface RecordingCheckpointPersistenceStatus {
  /** `memory` means both storage areas failed and the snapshot is retained in RAM only. */
  area: RecordingCheckpointStorageArea;
  /** True while an unsaved checkpoint is retained for a later retry. */
  pendingMemory: boolean;
  updatedAt?: string;
  lastError?: string;
}

export interface RecordingCheckpoint {
  version: typeof RECORDING_CHECKPOINT_VERSION;
  sessionId: string;
  status: RecordingCheckpointStatus;
  originTabId: number | null;
  activeTabs: number[];
  flow: Flow;
  updatedAt: string;
}

export interface RecordingPointer {
  sessionId: string;
  flowId: string;
  originTabId: number | null;
  startedAt: string;
}

interface StorageAreaLike {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

interface StorageAreas {
  session: StorageAreaLike | null;
  local: StorageAreaLike | null;
}

function resolveStorageArea(area: unknown): StorageAreaLike | null {
  if (!area || typeof (area as StorageAreaLike).get !== 'function') return null;
  if (typeof (area as StorageAreaLike).set !== 'function') return null;
  return area as StorageAreaLike;
}

/**
 * Resolve both backing areas. Session storage is preferred because it survives
 * service-worker termination but is cleared on browser restart — which matches
 * the lifetime of an "active recording". Local storage is the quota-safe
 * fallback when a session write fails.
 */
export function getRecordingStorageAreas(): StorageAreas {
  try {
    const chromeAny = (globalThis as { chrome?: any }).chrome;
    return {
      session: resolveStorageArea(chromeAny?.storage?.session),
      local: resolveStorageArea(chromeAny?.storage?.local),
    };
  } catch {
    return { session: null, local: null };
  }
}

/** Preferred area (session, else local). Kept for existing callers. */
export function getRecordingStorageArea(): StorageAreaLike | null {
  const { session, local } = getRecordingStorageAreas();
  return session ?? local;
}

function withStorageTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${STORAGE_OP_TIMEOUT_MS}ms`)),
        STORAGE_OP_TIMEOUT_MS,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ==================== Checkpoint write debounce ====================

let pendingCheckpoint: RecordingCheckpoint | null = null;
let checkpointTimer: ReturnType<typeof setTimeout> | null = null;
let writeChain: Promise<void> = Promise.resolve();

/**
 * Last checkpoint that could not be written anywhere. Retained in memory so a
 * later flush can retry instead of silently dropping the recording.
 */
let memoryCheckpoint: RecordingCheckpoint | null = null;

let persistenceStatus: RecordingCheckpointPersistenceStatus = {
  area: 'none',
  pendingMemory: false,
};

/** Snapshot of where the last checkpoint write landed (for recovery diagnostics). */
export function getRecordingCheckpointPersistenceStatus(): RecordingCheckpointPersistenceStatus {
  return { ...persistenceStatus };
}

function logWarn(...args: unknown[]): void {
  try {
    console.warn('[RecordingCheckpoint]', ...args);
  } catch {
    // ignore
  }
}

/**
 * Queue a checkpoint write. Repeated calls collapse into a single write within
 * the debounce window; the last snapshot wins. The delay is clamped to <= 5s.
 */
export function queueRecordingCheckpoint(
  checkpoint: RecordingCheckpoint | null,
  delayMs: number = CHECKPOINT_DEBOUNCE_MS,
): void {
  if (!checkpoint) return;
  pendingCheckpoint = checkpoint;
  if (checkpointTimer) return;
  const delay = Math.min(Math.max(0, Math.floor(delayMs)), CHECKPOINT_MAX_DEBOUNCE_MS);
  checkpointTimer = setTimeout(() => {
    checkpointTimer = null;
    void flushRecordingCheckpoint();
  }, delay);
  // Do not keep the worker alive solely for a checkpoint timer.
  try {
    (checkpointTimer as unknown as { unref?: () => void }).unref?.();
  } catch {
    // ignore
  }
}

/**
 * Flush any queued checkpoint immediately. Safe to call when nothing is queued.
 */
export async function flushRecordingCheckpoint(): Promise<void> {
  if (checkpointTimer) {
    clearTimeout(checkpointTimer);
    checkpointTimer = null;
  }
  const queued = pendingCheckpoint;
  pendingCheckpoint = null;
  // If the last write failed everywhere, retry the in-memory snapshot now.
  const checkpoint = queued ?? memoryCheckpoint;
  if (!checkpoint) {
    await writeChain.catch(() => undefined);
    return;
  }
  await writeRecordingCheckpointNow(checkpoint);
}

/** Drop a queued checkpoint without writing it. */
export function cancelPendingCheckpoint(): void {
  if (checkpointTimer) {
    clearTimeout(checkpointTimer);
    checkpointTimer = null;
  }
  pendingCheckpoint = null;
}

/**
 * Persist one snapshot. Session storage is primary; on quota/failure it falls
 * back to local storage (bounded). If both fail the snapshot is retained in
 * memory, the persistence status is marked `memory`, and a later flush retries.
 * Never throws — callers are fire-and-forget checkpoint producers.
 */
async function persistCheckpoint(checkpoint: RecordingCheckpoint): Promise<void> {
  const { session, local } = getRecordingStorageAreas();
  const key = STORAGE_KEYS.RR_RECORDING_STATE;
  let lastError: string | undefined;

  if (session) {
    try {
      await withStorageTimeout(session.set({ [key]: checkpoint }), 'session.set');
      memoryCheckpoint = null;
      persistenceStatus = {
        area: 'session',
        pendingMemory: false,
        updatedAt: checkpoint.updatedAt,
      };
      return;
    } catch (e) {
      lastError = errorMessage(e);
      logWarn('session checkpoint write failed; falling back to local', e);
    }
  }

  if (local) {
    try {
      await withStorageTimeout(local.set({ [key]: checkpoint }), 'local.set');
      memoryCheckpoint = null;
      persistenceStatus = {
        area: 'local',
        pendingMemory: false,
        updatedAt: checkpoint.updatedAt,
        ...(lastError ? { lastError } : {}),
      };
      logWarn('checkpoint persisted to local fallback', lastError);
      return;
    } catch (e) {
      lastError = errorMessage(e);
      logWarn('local checkpoint fallback failed', e);
    }
  }

  // No writable area, or every attempt failed. Keep the snapshot for retry and
  // report `memory` so recovery can surface the degradation instead of a ghost.
  memoryCheckpoint = checkpoint;
  persistenceStatus = {
    area: 'memory',
    pendingMemory: true,
    updatedAt: checkpoint.updatedAt,
    ...(lastError ? { lastError } : {}),
  };
  logWarn('checkpoint retained in memory after storage failure', lastError);
}

/** Persist a checkpoint immediately (bypassing the debounce). */
export async function writeRecordingCheckpointNow(checkpoint: RecordingCheckpoint): Promise<void> {
  const task = writeChain.catch(() => undefined).then(() => persistCheckpoint(checkpoint));
  writeChain = task.catch(() => undefined);
  // Never surface storage errors to fire-and-forget checkpoint producers; the
  // persistence status (memory/local) carries the degradation signal instead.
  await task.catch((e) => logWarn('unexpected checkpoint write failure', e));
}

function parseCheckpoint(raw: unknown): RecordingCheckpoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const cp = raw as Partial<RecordingCheckpoint>;
  if (cp.version !== RECORDING_CHECKPOINT_VERSION) return null;
  if (typeof cp.sessionId !== 'string' || !cp.sessionId) return null;
  if (!cp.flow || typeof cp.flow !== 'object') return null;
  if (cp.status !== 'recording' && cp.status !== 'paused' && cp.status !== 'stopping') {
    return null;
  }
  return {
    version: RECORDING_CHECKPOINT_VERSION,
    sessionId: cp.sessionId,
    status: cp.status,
    originTabId: typeof cp.originTabId === 'number' ? cp.originTabId : null,
    activeTabs: Array.isArray(cp.activeTabs)
      ? cp.activeTabs.filter((id): id is number => typeof id === 'number')
      : [],
    flow: cp.flow as Flow,
    updatedAt: typeof cp.updatedAt === 'string' ? cp.updatedAt : new Date().toISOString(),
  };
}

/** Read the persisted checkpoint, returning null when absent or malformed. */
export async function readRecordingCheckpoint(): Promise<RecordingCheckpoint | null> {
  const { session, local } = getRecordingStorageAreas();
  // Session first; if it is absent/malformed also consult the local fallback.
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      const result = await withStorageTimeout(
        area.get(STORAGE_KEYS.RR_RECORDING_STATE),
        'checkpoint.get',
      );
      const parsed = parseCheckpoint(result?.[STORAGE_KEYS.RR_RECORDING_STATE]);
      if (parsed) return parsed;
    } catch (e) {
      logWarn('failed to read checkpoint', e);
    }
  }
  return null;
}

/** Remove the persisted checkpoint. */
export async function clearRecordingCheckpoint(): Promise<void> {
  cancelPendingCheckpoint();
  memoryCheckpoint = null;
  persistenceStatus = { area: 'none', pendingMemory: false };
  const { session, local } = getRecordingStorageAreas();
  try {
    await writeChain.catch(() => undefined);
  } catch {
    // ignore
  }
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      await withStorageTimeout(area.remove(STORAGE_KEYS.RR_RECORDING_STATE), 'checkpoint.remove');
    } catch (e) {
      logWarn('failed to clear checkpoint', e);
    }
  }
}

// ==================== Start pointer ====================

/** Write the "recording started" pointer immediately (session, then local). */
export async function writeRecordingPointer(pointer: RecordingPointer): Promise<void> {
  const { session, local } = getRecordingStorageAreas();
  let lastError: unknown;
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      await withStorageTimeout(area.set({ [RECORDING_POINTER_KEY]: pointer }), 'pointer.set');
      return;
    } catch (e) {
      lastError = e;
      logWarn('failed to write pointer; trying next area', e);
    }
  }
  if (lastError) logWarn('failed to write pointer', lastError);
}

/** Read the "recording started" pointer from either area. */
export async function readRecordingPointer(): Promise<RecordingPointer | null> {
  const { session, local } = getRecordingStorageAreas();
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      const result = await withStorageTimeout(area.get(RECORDING_POINTER_KEY), 'pointer.get');
      const raw = result?.[RECORDING_POINTER_KEY];
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Partial<RecordingPointer>;
      if (typeof p.sessionId !== 'string' || !p.sessionId) continue;
      if (typeof p.flowId !== 'string' || !p.flowId) continue;
      return {
        sessionId: p.sessionId,
        flowId: p.flowId,
        originTabId: typeof p.originTabId === 'number' ? p.originTabId : null,
        startedAt: typeof p.startedAt === 'string' ? p.startedAt : new Date().toISOString(),
      };
    } catch (e) {
      logWarn('failed to read pointer', e);
    }
  }
  return null;
}

/** Remove the "recording started" pointer from both areas. */
export async function clearRecordingPointer(): Promise<void> {
  const { session, local } = getRecordingStorageAreas();
  for (const area of [session, local]) {
    if (!area) continue;
    try {
      await withStorageTimeout(area.remove(RECORDING_POINTER_KEY), 'pointer.remove');
    } catch (e) {
      logWarn('failed to clear pointer', e);
    }
  }
}
