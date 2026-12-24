/**
 * @fileoverview Interval Trigger Handler (M3.1)
 * @description
 * 使用 chrome.alarms 的 periodInMinutes 实现固定间隔触发。
 *
 * 策略：
 * - 每个触发器对应一个重复 alarm
 * - 使用 delayInMinutes 使首次触发在配置的间隔后
 */

import type { TriggerId } from '../../domain/ids';
import type { TriggerSpecByKind } from '../../domain/triggers';
import {
  alarmNameForTrigger,
  clearAlarmByName,
  clearAlarmsWithPrefix,
  parseTriggerIdFromAlarmName,
} from './alarm-utils';
import type {
  TriggerDispatchEvent,
  TriggerFireCallback,
  TriggerHandler,
  TriggerHandlerFactory,
} from './trigger-handler';

// ==================== Types ====================

type IntervalTriggerSpec = TriggerSpecByKind<'interval'>;

export interface IntervalTriggerHandlerDeps {
  logger?: Pick<Console, 'debug' | 'info' | 'warn' | 'error'>;
}

interface InstalledIntervalTrigger {
  spec: IntervalTriggerSpec;
  periodMinutes: number;
  version: number;
}

// ==================== Constants ====================

const ALARM_PREFIX = 'rr_v3_interval_';
const LOG_TAG = 'IntervalTriggerHandler';

// ==================== Utilities ====================

/**
 * 校验并规范化 periodMinutes
 */
function normalizePeriodMinutes(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('periodMinutes must be a finite number');
  }
  if (value < 1) {
    throw new Error('periodMinutes must be >= 1');
  }
  return value;
}

// ==================== Handler Implementation ====================

/**
 * 创建 interval 触发器处理器工厂
 */
export function createIntervalTriggerHandlerFactory(
  deps?: IntervalTriggerHandlerDeps,
): TriggerHandlerFactory<'interval'> {
  return (fireCallback) => createIntervalTriggerHandler(fireCallback, deps);
}

/**
 * 创建 interval 触发器处理器
 */
export function createIntervalTriggerHandler(
  fireCallback: TriggerFireCallback,
  deps?: IntervalTriggerHandlerDeps,
): TriggerHandler<'interval'> {
  const logger = deps?.logger ?? console;

  const installed = new Map<TriggerId, InstalledIntervalTrigger>();
  const versions = new Map<TriggerId, number>();
  let listening = false;

  /**
   * 递增版本号以使挂起的操作失效
   */
  function bumpVersion(triggerId: TriggerId): number {
    const next = (versions.get(triggerId) ?? 0) + 1;
    versions.set(triggerId, next);
    return next;
  }

  /**
   * Read an existing alarm without mutating it
   */
  async function getAlarm(name: string): Promise<chrome.alarms.Alarm | undefined> {
    if (!chrome.alarms?.get) return undefined;
    try {
      return (await Promise.resolve(chrome.alarms.get(name))) || undefined;
    } catch (e) {
      logger.debug('[IntervalTriggerHandler] alarms.get failed:', e);
      return undefined;
    }
  }

  /**
   * 调度 alarm
   */
  async function schedule(triggerId: TriggerId, expectedVersion: number): Promise<void> {
    if (!chrome.alarms?.create) {
      logger.warn('[IntervalTriggerHandler] chrome.alarms.create is unavailable');
      return;
    }

    const entry = installed.get(triggerId);
    if (!entry || entry.version !== expectedVersion) return;

    const name = alarmNameForTrigger(ALARM_PREFIX, triggerId);
    const periodInMinutes = entry.periodMinutes;

    try {
      // Do not reset the next fire on every trigger refresh. If the alarm
      // already exists with the same period, leave it untouched.
      const existing = await getAlarm(name);
      if (existing) {
        if (existing.periodInMinutes === periodInMinutes) return;
        // Period changed: replace it, but omit delayInMinutes so we do not
        // postpone the next fire by a whole extra period.
        await Promise.resolve(chrome.alarms.create(name, { periodInMinutes }));
        return;
      }

      // First install: delay the first fire by one period.
      await Promise.resolve(
        chrome.alarms.create(name, {
          delayInMinutes: periodInMinutes,
          periodInMinutes,
        }),
      );
    } catch (e) {
      logger.error(`[IntervalTriggerHandler] alarms.create failed for trigger "${triggerId}":`, e);
    }
  }

  /**
   * Alarm 事件处理（live listener 与冷启动重放共用）
   */
  async function handleAlarm(alarmName: string): Promise<boolean> {
    const triggerId = parseTriggerIdFromAlarmName(ALARM_PREFIX, alarmName);
    if (!triggerId) return false;

    const entry = installed.get(triggerId);
    if (!entry) return false;

    // 触发回调
    try {
      await fireCallback.onFire(
        triggerId,
        {
          sourceTabId: undefined,
          sourceUrl: undefined,
        },
        { eventKey: `alarm:${alarmName}` },
      );
    } catch (e) {
      logger.error(`[IntervalTriggerHandler] onFire failed for trigger "${triggerId}":`, e);
    }
    return true;
  }

  /**
   * Alarm 事件处理
   */
  const onAlarm = (alarm: chrome.alarms.Alarm): void => {
    void handleAlarm(alarm?.name ?? '');
  };

  /**
   * 确保正在监听 alarm 事件
   */
  function ensureListening(): void {
    if (listening) return;
    if (!chrome.alarms?.onAlarm?.addListener) {
      logger.warn('[IntervalTriggerHandler] chrome.alarms.onAlarm is unavailable');
      return;
    }
    chrome.alarms.onAlarm.addListener(onAlarm);
    listening = true;
  }

  /**
   * 停止监听 alarm 事件
   */
  function stopListening(): void {
    if (!listening) return;
    try {
      chrome.alarms.onAlarm.removeListener(onAlarm);
    } catch (e) {
      logger.debug('[IntervalTriggerHandler] removeListener failed:', e);
    } finally {
      listening = false;
    }
  }

  return {
    kind: 'interval',
    // Alarms survive service-worker restarts; clearing them on start would
    // reset every schedule's next fire.
    cleanupOnStart: false,

    async install(trigger: IntervalTriggerSpec): Promise<void> {
      const periodMinutes = normalizePeriodMinutes(trigger.periodMinutes);

      const version = bumpVersion(trigger.id);
      installed.set(trigger.id, {
        spec: { ...trigger, periodMinutes },
        periodMinutes,
        version,
      });

      ensureListening();
      await schedule(trigger.id, version);
    },

    async uninstall(triggerId: string): Promise<void> {
      const id = triggerId as TriggerId;
      bumpVersion(id);
      installed.delete(id);
      await clearAlarmByName(alarmNameForTrigger(ALARM_PREFIX, id), logger, LOG_TAG);

      if (installed.size === 0) {
        stopListening();
      }
    },

    async uninstallAll(): Promise<void> {
      for (const id of installed.keys()) {
        bumpVersion(id);
      }
      installed.clear();
      await clearAlarmsWithPrefix(ALARM_PREFIX, logger, LOG_TAG);
      stopListening();
    },

    getInstalledIds(): string[] {
      return Array.from(installed.keys());
    },

    dispatchEvent(event: TriggerDispatchEvent): boolean | Promise<boolean> {
      if (event.kind !== 'alarm') return false;
      return handleAlarm(event.alarmName);
    },
  };
}
