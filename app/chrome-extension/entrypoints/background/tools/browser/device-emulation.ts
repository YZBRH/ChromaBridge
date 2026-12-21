/**
 * Tab-scoped emulation bookkeeping.
 *
 * CDP exposes no getters for device metrics, user-agent or touch overrides, so
 * chrome_emulate records what it applied. chrome_screenshot reads that record
 * before applying a device preset and restores it afterwards (or clears the
 * overrides when the tab had none).
 */
import type { DevicePreset } from 'chromabridge-shared';
import { cdpSessionManager } from '@/utils/cdp-session-manager';

export const SCREENSHOT_DEVICE_OWNER = 'screenshot-device';

export interface EmulatedViewport {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
}

export interface EmulationSnapshot {
  viewport?: EmulatedViewport;
  /** Empty string means "cleared by the caller"; still replayed on restore. */
  userAgent?: string;
  touch?: boolean;
}

const snapshots = new Map<number, EmulationSnapshot>();

export function getEmulationSnapshot(tabId: number): EmulationSnapshot | undefined {
  const snapshot = snapshots.get(tabId);
  if (!snapshot) return undefined;
  return {
    ...snapshot,
    viewport: snapshot.viewport ? { ...snapshot.viewport } : undefined,
  };
}

/** Merge one tool's applied overrides into the tab's snapshot. */
export function rememberEmulation(tabId: number, patch: Partial<EmulationSnapshot>): void {
  const next: EmulationSnapshot = { ...(snapshots.get(tabId) ?? {}) };
  if (patch.viewport !== undefined) {
    next.viewport = { ...patch.viewport };
  }
  if (patch.userAgent !== undefined) {
    next.userAgent = patch.userAgent;
  }
  if (patch.touch !== undefined) {
    next.touch = patch.touch;
  }
  snapshots.set(tabId, next);
}

export function clearEmulationSnapshot(tabId: number): void {
  snapshots.delete(tabId);
}

export async function applyViewport(tabId: number, viewport: EmulatedViewport): Promise<void> {
  await cdpSessionManager.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.deviceScaleFactor,
    mobile: viewport.mobile,
  });
}

export async function applyUserAgent(tabId: number, userAgent: string): Promise<void> {
  await cdpSessionManager.sendCommand(tabId, 'Emulation.setUserAgentOverride', { userAgent });
}

export async function applyTouch(tabId: number, enabled: boolean): Promise<void> {
  await cdpSessionManager.sendCommand(tabId, 'Emulation.setTouchEmulationEnabled', {
    enabled,
    ...(enabled ? { maxTouchPoints: 5 } : {}),
  });
}

export interface DeviceOverrides {
  viewport?: Partial<EmulatedViewport>;
  userAgent?: string;
  touch?: boolean;
}

export interface AppliedDevice {
  viewport: EmulatedViewport;
  userAgent?: string;
  touch: boolean;
}

/** Apply a preset, letting explicit fields override the preset's values. */
export async function applyDevicePreset(
  tabId: number,
  preset: DevicePreset,
  overrides: DeviceOverrides = {},
): Promise<AppliedDevice> {
  const viewport: EmulatedViewport = {
    width: overrides.viewport?.width ?? preset.width,
    height: overrides.viewport?.height ?? preset.height,
    deviceScaleFactor: overrides.viewport?.deviceScaleFactor ?? preset.deviceScaleFactor,
    mobile: overrides.viewport?.mobile ?? preset.mobile,
  };
  await applyViewport(tabId, viewport);

  const userAgent = overrides.userAgent !== undefined ? overrides.userAgent : preset.userAgent;
  if (userAgent) await applyUserAgent(tabId, userAgent);

  const touch = overrides.touch ?? preset.touch;
  await applyTouch(tabId, touch);

  return { viewport, userAgent, touch };
}

/**
 * Replay a snapshot, or clear device metrics, UA and touch when the tab had no
 * recorded overrides. Never throws: a restore failure must not mask the
 * capture error that triggered it.
 */
export async function restoreEmulation(
  tabId: number,
  snapshot: EmulationSnapshot | undefined,
): Promise<string[]> {
  const warnings: string[] = [];
  const attempt = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch (error) {
      warnings.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  if (snapshot?.viewport) {
    await attempt('viewport', () => applyViewport(tabId, snapshot.viewport as EmulatedViewport));
  } else {
    await attempt('viewport', () =>
      cdpSessionManager.sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride'),
    );
  }

  if (snapshot?.userAgent !== undefined) {
    await attempt('userAgent', () => applyUserAgent(tabId, snapshot.userAgent as string));
  } else {
    await attempt('userAgent', () => applyUserAgent(tabId, ''));
  }

  if (snapshot?.touch !== undefined) {
    await attempt('touch', () => applyTouch(tabId, snapshot.touch as boolean));
  } else {
    await attempt('touch', () => applyTouch(tabId, false));
  }

  return warnings;
}
