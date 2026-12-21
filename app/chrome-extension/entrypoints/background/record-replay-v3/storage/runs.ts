/**
 * @fileoverview RunRecordV3 持久化
 * @description 实现 Run 记录的 CRUD 操作
 */

import type { RunId } from '../domain/ids';
import type { RunRecordV3 } from '../domain/events';
import { RUN_SCHEMA_VERSION, isTerminalStatus } from '../domain/events';
import { RR_ERROR_CODES, createRRError } from '../domain/errors';
import type {
  RunListOptions,
  RunPruneOptions,
  RunPruneResult,
  RunsStore,
} from '../engine/storage/storage-port';
import { RR_V3_STORES, withTransaction } from './db';

/**
 * 校验 Run 记录结构
 */
function validateRunRecord(record: RunRecordV3): void {
  // 校验 schema 版本
  if (record.schemaVersion !== RUN_SCHEMA_VERSION) {
    throw createRRError(
      RR_ERROR_CODES.VALIDATION_ERROR,
      `Invalid schema version: expected ${RUN_SCHEMA_VERSION}, got ${record.schemaVersion}`,
    );
  }

  // 校验必填字段
  if (!record.id) {
    throw createRRError(RR_ERROR_CODES.VALIDATION_ERROR, 'Run id is required');
  }
  if (!record.flowId) {
    throw createRRError(RR_ERROR_CODES.VALIDATION_ERROR, 'Run flowId is required');
  }
  if (!record.status) {
    throw createRRError(RR_ERROR_CODES.VALIDATION_ERROR, 'Run status is required');
  }
}

/**
 * IDB request helper - promisify IDBRequest
 */
function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * 创建 RunsStore 实现
 */
export function createRunsStore(): RunsStore {
  return {
    async list(opts?: RunListOptions): Promise<RunRecordV3[]> {
      return withTransaction(RR_V3_STORES.RUNS, 'readonly', async (stores) => {
        const store = stores[RR_V3_STORES.RUNS];
        const all = await idbRequest(store.getAll());
        const runs = Array.isArray(all) ? (all as RunRecordV3[]) : [];
        const before = opts?.before;
        const filtered =
          typeof before === 'number' ? runs.filter((r) => r.createdAt < before) : runs;
        // Newest first, then apply the caller's page size.
        filtered.sort((a, b) => b.createdAt - a.createdAt);
        const limit = opts?.limit;
        if (typeof limit === 'number' && limit >= 0) return filtered.slice(0, limit);
        return filtered;
      });
    },

    async get(id: RunId): Promise<RunRecordV3 | null> {
      return withTransaction(RR_V3_STORES.RUNS, 'readonly', async (stores) => {
        const store = stores[RR_V3_STORES.RUNS];
        return new Promise<RunRecordV3 | null>((resolve, reject) => {
          const request = store.get(id);
          request.onsuccess = () => resolve((request.result as RunRecordV3) ?? null);
          request.onerror = () => reject(request.error);
        });
      });
    },

    async save(record: RunRecordV3): Promise<void> {
      // 校验
      validateRunRecord(record);

      return withTransaction(RR_V3_STORES.RUNS, 'readwrite', async (stores) => {
        const store = stores[RR_V3_STORES.RUNS];
        return new Promise<void>((resolve, reject) => {
          const request = store.put(record);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      });
    },

    async patch(id: RunId, patch: Partial<RunRecordV3>): Promise<void> {
      return withTransaction(RR_V3_STORES.RUNS, 'readwrite', async (stores) => {
        const store = stores[RR_V3_STORES.RUNS];

        // 先读取现有记录
        const existing = await new Promise<RunRecordV3 | null>((resolve, reject) => {
          const request = store.get(id);
          request.onsuccess = () => resolve((request.result as RunRecordV3) ?? null);
          request.onerror = () => reject(request.error);
        });

        if (!existing) {
          throw createRRError(RR_ERROR_CODES.INTERNAL, `Run "${id}" not found`);
        }

        // 合并并更新
        const updated: RunRecordV3 = {
          ...existing,
          ...patch,
          id: existing.id, // 确保 id 不变
          schemaVersion: existing.schemaVersion, // 确保版本不变
          updatedAt: Date.now(),
        };

        return new Promise<void>((resolve, reject) => {
          const request = store.put(updated);
          request.onsuccess = () => resolve();
          request.onerror = () => reject(request.error);
        });
      });
    },

    async prune(opts: RunPruneOptions = {}): Promise<RunPruneResult> {
      const keepRuns =
        opts.keepRuns === undefined
          ? 200
          : Math.max(0, Math.floor(Number.isFinite(opts.keepRuns) ? opts.keepRuns : 200));
      const maxAgeMs =
        opts.maxAgeMs === undefined
          ? undefined
          : Math.max(0, Math.floor(Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : 0));
      const now = opts.now ?? Date.now();

      return withTransaction(
        [RR_V3_STORES.RUNS, RR_V3_STORES.EVENTS],
        'readwrite',
        async (stores) => {
          const runsStore = stores[RR_V3_STORES.RUNS];
          const eventsStore = stores[RR_V3_STORES.EVENTS];

          const all = await idbRequest(runsStore.getAll());
          const runs = Array.isArray(all) ? (all as RunRecordV3[]) : [];

          // Never evict active runs: their runner/UI may still reference them.
          const terminal = runs
            .filter((r) => isTerminalStatus(r.status))
            .sort((a, b) => b.createdAt - a.createdAt);

          const toDelete = terminal.filter((run, index) => {
            if (index >= keepRuns) return true;
            if (maxAgeMs !== undefined && now - run.createdAt > maxAgeMs) return true;
            return false;
          });

          const deletedRunIds: RunId[] = [];
          for (const run of toDelete) {
            // Delete the run's events via the compound key range [runId, 0..MAX].
            await idbRequest(
              eventsStore.delete(IDBKeyRange.bound([run.id, 0], [run.id, Number.MAX_SAFE_INTEGER])),
            );
            await idbRequest(runsStore.delete(run.id));
            deletedRunIds.push(run.id);
          }

          return { deletedRunIds };
        },
      );
    },
  };
}
