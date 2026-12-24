/**
 * Regression tests for the built-in cron parser day-of-month/day-of-week
 * matching semantics. A `*` day field expands to every possible value; the
 * matcher must not treat that as an unrestricted OR input.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCronTriggerHandlerFactory } from '@/entrypoints/background/record-replay-v3/engine/triggers/cron-trigger';

function createSilentLogger(): Pick<Console, 'debug' | 'info' | 'warn' | 'error'> {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

describe('V3 CronTriggerHandler built-in parser day matching', () => {
  let createdAlarms: Map<string, { when?: number }>;

  beforeEach(() => {
    createdAlarms = new Map();
    const alarms = {
      create: vi.fn((name: string, info: { when?: number }) => {
        createdAlarms.set(name, info);
      }),
      clear: vi.fn((name: string) => {
        createdAlarms.delete(name);
        return true;
      }),
      getAll: vi.fn(async () =>
        Array.from(createdAlarms.entries()).map(([name, info]) => ({
          name,
          scheduledTime: info.when ?? 0,
        })),
      ),
      onAlarm: { addListener: vi.fn(), removeListener: vi.fn() },
    };
    (globalThis.chrome as unknown as { alarms: unknown }).alarms = alarms;
  });

  async function nextFireAt(cron: string, nowMs: number): Promise<number> {
    const handler = createCronTriggerHandlerFactory({
      logger: createSilentLogger(),
      now: () => nowMs as never,
    })({ onFire: vi.fn(async () => {}) });
    await handler.install({
      id: 't1' as never,
      kind: 'cron',
      enabled: true,
      flowId: 'flow-1' as never,
      cron,
      timezone: 'UTC',
    });
    const when = createdAlarms.get('rr_v3_cron_t1')?.when;
    expect(typeof when).toBe('number');
    return when!;
  }

  it('does not match every day when only day-of-week is restricted', async () => {
    // Sunday 2024-01-14 00:00 UTC -> next Monday 09:00 UTC.
    const next = await nextFireAt('0 9 * * 1', Date.UTC(2024, 0, 14, 0, 0, 0));
    expect(next).toBe(Date.UTC(2024, 0, 15, 9, 0, 0));
  });

  it('does not match every day when only day-of-month is restricted', async () => {
    // Wednesday 2024-01-10 00:00 UTC -> the 15th at 09:00 UTC.
    const next = await nextFireAt('0 9 15 * *', Date.UTC(2024, 0, 10, 0, 0, 0));
    expect(next).toBe(Date.UTC(2024, 0, 15, 9, 0, 0));
  });

  it('uses OR when both day fields are restricted (standard cron semantics)', async () => {
    // Tuesday 2024-01-16 -> Saturday the 20th (DOM) comes before Monday the 22nd (DOW).
    const next = await nextFireAt('0 9 20 * 1', Date.UTC(2024, 0, 16, 0, 0, 0));
    expect(next).toBe(Date.UTC(2024, 0, 20, 9, 0, 0));
  });

  it('still matches every day when both day fields are wildcards', async () => {
    const next = await nextFireAt('0 9 * * *', Date.UTC(2024, 0, 10, 0, 0, 0));
    expect(next).toBe(Date.UTC(2024, 0, 10, 9, 0, 0));
  });
});
