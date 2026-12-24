/**
 * Shared chrome.alarms helpers for trigger handlers.
 *
 * Interval, once and cron handlers each own a disjoint alarm prefix but repeat
 * the same name parsing and defensive clear logic. Keeping it here avoids the
 * three copies drifting apart.
 */

import type { TriggerId } from '../../domain/ids';

type AlarmLogger = Pick<Console, 'debug' | 'warn'>;

/** Build the alarm name owned by a handler family. */
export function alarmNameForTrigger(prefix: string, triggerId: TriggerId): string {
  return `${prefix}${triggerId}`;
}

/** Extract the trigger id from an alarm name, or null for unrelated alarms. */
export function parseTriggerIdFromAlarmName(prefix: string, name: string): TriggerId | null {
  if (!name.startsWith(prefix)) return null;
  const id = name.slice(prefix.length);
  return id ? (id as TriggerId) : null;
}

/** Clear one alarm; unavailable APIs and failures are non-fatal. */
export async function clearAlarmByName(
  name: string,
  logger: AlarmLogger,
  logTag: string,
): Promise<void> {
  if (!chrome.alarms?.clear) return;
  try {
    await Promise.resolve(chrome.alarms.clear(name));
  } catch (e) {
    logger.debug(`[${logTag}] alarms.clear failed:`, e);
  }
}

/** Clear every alarm whose name carries the given handler prefix. */
export async function clearAlarmsWithPrefix(
  prefix: string,
  logger: AlarmLogger,
  logTag: string,
): Promise<void> {
  if (!chrome.alarms?.getAll || !chrome.alarms?.clear) return;
  try {
    const alarms = await Promise.resolve(chrome.alarms.getAll());
    const list = Array.isArray(alarms) ? alarms : [];
    await Promise.all(
      list
        .filter((a) => typeof a?.name === 'string' && a.name.startsWith(prefix))
        .map((a) => clearAlarmByName(a.name, logger, logTag)),
    );
  } catch (e) {
    logger.debug(`[${logTag}] alarms.getAll failed:`, e);
  }
}
