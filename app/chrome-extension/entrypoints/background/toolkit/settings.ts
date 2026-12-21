import {
  defaultWebToolkitSettings,
  normalizeWebToolkitSettings,
  type WebToolkitSettings,
} from 'chromabridge-shared';
import { STORAGE_KEYS } from '@/common/constants';

const STORAGE_KEY = STORAGE_KEYS.WEB_TOOLKIT_SETTINGS;

let current: WebToolkitSettings = defaultWebToolkitSettings();
let loaded = false;
let signature = JSON.stringify(current);

export function toolkitSettingsSignature(settings: WebToolkitSettings): string {
  return JSON.stringify(settings);
}

export async function loadToolkitSettings(force = false): Promise<WebToolkitSettings> {
  if (loaded && !force) return current;
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    current = normalizeWebToolkitSettings(stored[STORAGE_KEY]);
  } catch {
    current = defaultWebToolkitSettings();
  }
  loaded = true;
  signature = toolkitSettingsSignature(current);
  return current;
}

export function getToolkitSettings(): WebToolkitSettings {
  return current;
}

let settingsMutationChain: Promise<unknown> = Promise.resolve();

/**
 * Serialize read-modify-write operations on the toolkit settings (saves vs.
 * pool rotation) so an in-flight save cannot be clobbered by a forced reload.
 */
export function withSettingsMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = settingsMutationChain.then(fn, fn);
  settingsMutationChain = run.catch(() => undefined);
  return run;
}

export async function persistToolkitSettings(next: unknown): Promise<WebToolkitSettings> {
  const normalized = normalizeWebToolkitSettings(next);
  current = normalized;
  signature = toolkitSettingsSignature(normalized);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  return normalized;
}

/**
 * Apply a settings value that changed outside this module (another extension
 * page or devtools). Returns true when the value differs from what we wrote.
 */
export function adoptExternalToolkitSettings(value: unknown): boolean {
  const normalized = normalizeWebToolkitSettings(value);
  const nextSignature = toolkitSettingsSignature(normalized);
  if (nextSignature === signature) return false;
  current = normalized;
  signature = nextSignature;
  return true;
}
