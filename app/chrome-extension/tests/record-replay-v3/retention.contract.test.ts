import { beforeEach, describe, expect, it } from 'vitest';
import {
  RUN_SCHEMA_VERSION,
  closeRrV3Db,
  deleteRrV3Db,
} from '@/entrypoints/background/record-replay-v3';
import type { RunRecordV3 } from '@/entrypoints/background/record-replay-v3';
import { createRunsStore } from '@/entrypoints/background/record-replay-v3/storage/runs';
import { createEventsStore } from '@/entrypoints/background/record-replay-v3/storage/events';

function runRecord(
  id: string,
  createdAt: number,
  status: RunRecordV3['status'] = 'succeeded',
): RunRecordV3 {
  return {
    schemaVersion: RUN_SCHEMA_VERSION,
    id: id as RunRecordV3['id'],
    flowId: 'flow-1' as RunRecordV3['flowId'],
    status,
    createdAt,
    updatedAt: createdAt,
    attempt: 1,
    maxAttempts: 1,
    nextSeq: 0,
  };
}

describe('V3 run retention/prune', () => {
  beforeEach(async () => {
    await deleteRrV3Db();
    closeRrV3Db();
  });

  it('keeps the newest terminal runs, deletes older runs and their events', async () => {
    const runs = createRunsStore();
    const events = createEventsStore();

    for (let i = 0; i < 5; i++) {
      await runs.save(runRecord(`run-${i}`, i * 1000));
      await events.append({
        runId: `run-${i}` as RunRecordV3['id'],
        type: 'run.queued',
        flowId: 'flow-1' as RunRecordV3['flowId'],
      });
    }

    const result = await runs.prune!({ keepRuns: 2, now: 10_000 });

    expect(result.deletedRunIds.sort()).toEqual(['run-0', 'run-1', 'run-2']);

    const remaining = await runs.list();
    expect(remaining.map((r) => r.id).sort()).toEqual(['run-3', 'run-4']);

    expect(await events.list('run-0' as RunRecordV3['id'])).toHaveLength(0);
    expect(await events.list('run-4' as RunRecordV3['id'])).toHaveLength(1);
  });

  it('never evicts active runs', async () => {
    const runs = createRunsStore();
    await runs.save(runRecord('run-active', 0, 'running'));
    await runs.save(runRecord('run-done', 1_000));

    const result = await runs.prune!({ keepRuns: 0, now: 10_000 });

    expect(result.deletedRunIds).toEqual(['run-done']);
    expect((await runs.get('run-active' as RunRecordV3['id']))?.status).toBe('running');
  });

  it('honors maxAgeMs for terminal runs', async () => {
    const runs = createRunsStore();
    await runs.save(runRecord('run-old', 1_000));
    await runs.save(runRecord('run-new', 9_000));

    const result = await runs.prune!({ keepRuns: 10, maxAgeMs: 5_000, now: 10_000 });

    expect(result.deletedRunIds).toEqual(['run-old']);
    expect((await runs.get('run-new' as RunRecordV3['id']))?.id).toBe('run-new');
  });

  it('caps list() pagination newest-first', async () => {
    const runs = createRunsStore();
    for (let i = 0; i < 5; i++) await runs.save(runRecord(`run-${i}`, i));

    const page = await runs.list({ limit: 2 });
    expect(page.map((r) => r.id)).toEqual(['run-4', 'run-3']);

    const older = await runs.list({ limit: 10, before: 3 });
    expect(older.map((r) => r.id)).toEqual(['run-2', 'run-1', 'run-0']);
  });
});
