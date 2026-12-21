/**
 * Pure helpers for the popup / sidepanel UI sync paths.
 *
 * These live outside the Vue components so the ordering and request-ownership
 * rules can be unit tested without mounting Chrome extension UI. They also make
 * the "same value means no write" rule explicit: storage.onChanged handlers use
 * `sameOrder` to ignore their own echoes instead of re-writing the same order
 * back into storage (which would start a write/echo loop).
 */

/** Keep only known keys, de-duplicate and append missing defaults in order. */
export function normalizeOrderList<T extends string>(value: unknown, defaults: readonly T[]): T[] {
  const valid = Array.isArray(value)
    ? value.filter(
        (key): key is T => typeof key === 'string' && (defaults as readonly string[]).includes(key),
      )
    : [];
  const unique = [...new Set(valid)];
  return [...unique, ...defaults.filter((key) => !unique.includes(key))];
}

export function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * Replace only the toolkit slots in a popup-wide order, leaving the quick
 * tools in their existing positions.
 */
export function mergeToolkitSlots<T extends string>(
  order: readonly T[],
  isToolkit: (key: T) => boolean,
  toolkitOrder: readonly string[],
): T[] {
  let index = 0;
  return order.map((key) =>
    isToolkit(key) ? ((toolkitOrder[index++] as T | undefined) ?? key) : key,
  );
}

export interface SidepanelRequestDecisionInput {
  seq?: unknown;
  /** Sequence already applied by this sidepanel instance (or persisted). */
  consumedSeq?: unknown;
  /** Window the popup asked for. -2 (WINDOW_ID_CURRENT) / missing = unknown. */
  requestWindow?: unknown;
  /** Window this sidepanel instance belongs to, when known. */
  currentWindow?: number | null;
}

/**
 * A popup request is one-shot: apply it only when its sequence has not been
 * consumed yet, and only in the window the popup was opened from.
 */
export function shouldApplySidepanelRequest(input: SidepanelRequestDecisionInput): boolean {
  if (typeof input.seq !== 'string' || !input.seq) return false;
  if (input.seq === input.consumedSeq) return false;
  if (
    typeof input.requestWindow === 'number' &&
    input.requestWindow > 0 &&
    typeof input.currentWindow === 'number' &&
    input.requestWindow !== input.currentWindow
  ) {
    return false;
  }
  return true;
}

/** A rescan reply is only useful when it was produced after the rescan started. */
export function isFreshTechSnapshot(snapshotTime: number, startedAt: number): boolean {
  return Number.isFinite(snapshotTime) && snapshotTime >= startedAt;
}
