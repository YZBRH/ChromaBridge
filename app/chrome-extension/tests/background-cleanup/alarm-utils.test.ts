import { describe, expect, it, vi } from 'vitest';

import {
  alarmNameForTrigger,
  clearAlarmByName,
  clearAlarmsWithPrefix,
  parseTriggerIdFromAlarmName,
} from '@/entrypoints/background/record-replay-v3/engine/triggers/alarm-utils';

const PREFIX = 'rr_v3_cron_';

function silentLogger() {
  return { debug: vi.fn(), warn: vi.fn() };
}

describe('RR-V3 trigger alarm utilities', () => {
  it('builds and parses trigger alarm names with namespace boundaries', () => {
    expect(alarmNameForTrigger(PREFIX, 't-1' as never)).toBe('rr_v3_cron_t-1');
    expect(parseTriggerIdFromAlarmName(PREFIX, 'rr_v3_cron_t-1')).toBe('t-1');
    expect(parseTriggerIdFromAlarmName(PREFIX, 'rr_v3_interval_t-1')).toBeNull();
    expect(parseTriggerIdFromAlarmName(PREFIX, 'rr_v3_cron_')).toBeNull();
    expect(parseTriggerIdFromAlarmName(PREFIX, 'unrelated')).toBeNull();
  });

  it('clears only alarms with the requested prefix', async () => {
    const clear = vi.fn(async () => true);
    (globalThis.chrome as unknown as { alarms: unknown }).alarms = {
      clear,
      getAll: vi.fn(async () => [
        { name: 'rr_v3_cron_t1', scheduledTime: 0 },
        { name: 'rr_v3_interval_t2', scheduledTime: 0 },
        { name: 'other', scheduledTime: 0 },
      ]),
    };

    await clearAlarmsWithPrefix(PREFIX, silentLogger(), 'CronTriggerHandler');

    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith('rr_v3_cron_t1');
  });

  it('swallows clear failures and reports them at debug level', async () => {
    const logger = silentLogger();
    const error = new Error('clear failed');
    (globalThis.chrome as unknown as { alarms: unknown }).alarms = {
      clear: vi.fn(async () => {
        throw error;
      }),
    };

    await expect(clearAlarmByName('rr_v3_cron_t1', logger, 'CronTriggerHandler')).resolves.toBe(
      undefined,
    );
    expect(logger.debug).toHaveBeenCalledWith('[CronTriggerHandler] alarms.clear failed:', error);
  });
});
